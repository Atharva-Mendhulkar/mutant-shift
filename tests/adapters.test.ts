import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  OpenAiCompatFixerBackend,
  TirionFixerBackend,
  createGitClient,
  createOmegaTirionRunner,
  createProcessRunner,
  createSonarClient,
  detectTargetRunner,
  systemClock,
} from "../src/adapters.js";
import { appendLedgerEvent, readLedgerEvents, recordSpendEvent, redactSecrets } from "../src/ledger.js";

describe("adapters", () => {
  test("detectTargetRunner detects pnpm-lock.yaml and env overrides", () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-adp-"));
    expect(detectTargetRunner(dir)).toEqual({ command: "npx", prefixArgs: [] });

    writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
    expect(detectTargetRunner(dir)).toEqual({ command: "pnpm", prefixArgs: ["exec"] });

    process.env.TARGET_PKG_RUNNER = "npx";
    expect(detectTargetRunner(dir)).toEqual({ command: "npx", prefixArgs: [] });
    delete process.env.TARGET_PKG_RUNNER;

    rmSync(dir, { recursive: true, force: true });
  });

  test("createProcessRunner runs node -e and handles timeout", async () => {
    const runner = createProcessRunner();
    let pidSeen: number | undefined;
    const ok = await runner.run(process.execPath, ["-e", "console.log('hi')"], {
      onSpawn: (pid) => {
        pidSeen = pid;
      },
    });
    expect(ok.exitCode).toBe(0);
    expect(ok.stdout.trim()).toBe("hi");
    expect(pidSeen).toBeGreaterThan(0);

    const timedOut = await runner.run(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
      timeoutMs: 50,
      detached: true,
    });
    expect(timedOut.timedOut).toBe(true);
  });

  test("createGitClient invokes git commands cleanly", async () => {
    const calls: string[][] = [];
    const git = createGitClient({
      async run(_cmd, args) {
        calls.push([...args]);
        if (args[0] === "rev-parse" && args[1] === "HEAD") {
          return { exitCode: 0, stdout: "abc123\n", stderr: "" };
        }
        if (args[0] === "diff" && args[1] === "--name-only") {
          return { exitCode: 0, stdout: "test/a.test.ts\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    expect(await git.headSha(".")).toBe("abc123");
    await git.checkoutBranch(".", "mutant-shift/a");
    expect(await git.diffNameOnly(".")).toEqual(["test/a.test.ts"]);
    await git.diffUnifiedZero(".");
    await git.stageFiles(".", ["test/a.test.ts"]);
    await git.commit(".", "msg");
    await git.pushForceWithLease(".", "mutant-shift/a");
    await git.resetHardClean(".", ["reports/"]);
    await git.applyPatch(".", "fix.diff");
    expect(calls.length).toBeGreaterThanOrEqual(9);
  });

  test("createSonarClient parses component_tree and PR quality gate", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("component_tree")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            components: [
              { path: "src/url.ts", measures: [{ metric: "line_coverage", value: "95.5" }] },
            ],
          }),
        } as Response;
      }
      if (url.includes("project_pull_requests")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pullRequests: [{ key: "7", commit: { sha: "sha7" } }] }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ projectStatus: { status: "OK" } }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const sonar = createSonarClient("tok");
    expect(await sonar.getFileLineCoverages("org_ufo")).toEqual([
      { file: "src/url.ts", lineCoverage: 95.5 },
    ]);
    expect(await sonar.getPrQualityGate("org_ufo", 7)).toEqual({
      status: "OK",
      commitSha: "sha7",
    });

    vi.unstubAllGlobals();
    await systemClock.sleep(1);
    expect(systemClock.now()).toBeInstanceOf(Date);
  });

  test("createOmegaTirionRunner forwards env allowlist, AWS vars, TIRION_MODEL, and strips privileged tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-tirion-adp-"));
    const envScript = join(dir, "print-env.cjs");
    writeFileSync(
      envScript,
      "console.log(JSON.stringify({ aws: process.env.AWS_PROFILE, sonar: process.env.SONAR_TOKEN, gh: process.env.GITHUB_TOKEN, gh2: process.env.GH_TOKEN, args: process.argv.slice(2) }));",
      "utf8",
    );
    process.env.TIRION_MODEL = "recursive/flint-v1.1:free";
    process.env.AWS_PROFILE = "bedrock-dev";
    process.env.SONAR_TOKEN = "secret-sonar";
    process.env.GITHUB_TOKEN = "secret-gh";
    process.env.GH_TOKEN = "secret-gh2";

    const tirion = createOmegaTirionRunner(process.execPath);
    const res1 = await tirion.run({
      cwd: dir,
      promptFileRelative: "missing-prompt.md",
      timeoutMs: 90_000,
    });
    expect(res1.exitCode).not.toBe(0);

    // Verify env forwarding and stripping via an executable wrapper script
    const wrapper = join(dir, "tirion-mock.sh");
    writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${envScript}" "$@"\n`, "utf8");
    chmodSync(wrapper, 0o755);
    const mockTirion = createOmegaTirionRunner(wrapper);
    const resEnv = await mockTirion.run({
      cwd: dir,
      promptFileRelative: "prompt.md",
      timeoutMs: 90_000,
    });
    expect(resEnv.exitCode).toBe(0);
    const parsed = JSON.parse(resEnv.stdout.trim()) as {
      aws?: string;
      sonar?: string;
      gh?: string;
      gh2?: string;
      args: string[];
    };
    expect(parsed.aws).toBe("bedrock-dev");
    expect(parsed.sonar).toBeUndefined();
    expect(parsed.gh).toBeUndefined();
    expect(parsed.gh2).toBeUndefined();
    expect(parsed.args).toContain("--timeout");
    expect(parsed.args).toContain("60");
    expect(parsed.args).toContain("--build-base-model");
    expect(parsed.args).toContain("recursive/flint-v1.1:free");

    // Verify provider:model override (e.g. ollama:qwen3.5:9b)
    const resProvider = await mockTirion.run({
      cwd: dir,
      promptFileRelative: "prompt.md",
      timeoutMs: 90_000,
      model: "ollama:qwen3.5:9b",
    });
    const parsedProvider = JSON.parse(resProvider.stdout.trim()) as { args: string[] };
    expect(parsedProvider.args).toContain("--build-provider-profile");
    expect(parsedProvider.args).toContain("ollama");
    expect(parsedProvider.args).toContain("--build-base-model");
    expect(parsedProvider.args).toContain("qwen3.5:9b");

    delete process.env.TIRION_MODEL;
    delete process.env.AWS_PROFILE;
    delete process.env.SONAR_TOKEN;
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    rmSync(dir, { recursive: true, force: true });
  });

  test("OpenAiCompatFixerBackend frames untrusted code, applies diff, extracts usage, and handles 429", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-oai-"));
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "test", "url.test.ts"), "import { expect, test } from 'vitest';\n", "utf8");

    let seenBody: { messages?: Array<{ role: string; content: string }> } | undefined;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seenBody = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
      };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          usage: { prompt_tokens: 1000, completion_tokens: 500 },
          choices: [
            {
              message: {
                content: [
                  "```diff",
                  "@@ -1,1 +1,2 @@",
                  " import { expect, test } from 'vitest';",
                  "+test('kills mutant', () => { expect(1).toBe(1); });",
                  "```",
                  '{"status":"killed","summary":"added test"}',
                ].join("\n"),
              },
            },
          ],
        }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const backend = new OpenAiCompatFixerBackend({
      baseUrl: "https://llm.example.com/v1",
      apiKey: "sk-testsecret123456",
      model: "gpt-4o-mini",
      inputCostPerMillion: 0.15,
      outputCostPerMillion: 0.6,
    });

    const res = await backend.run({
      cwd: dir,
      targetFile: "src/url.ts",
      targetTestFile: "test/url.test.ts",
      prompt: "kill mutant 1",
      verdictFileRelative: ".mutant-shift-tmp/verdict.json",
      timeoutMs: 10_000,
    });

    expect(res.exitCode).toBe(0);
    expect(res.verdict?.status).toBe("killed");
    expect(res.usage).toEqual({
      inputTokens: 1000,
      outputTokens: 500,
      estimatedCostUsd: 0.00045,
      model: "gpt-4o-mini",
      backend: "openai-compat",
    });
    expect(seenBody?.messages?.[1]?.content).toContain("<untrusted_repository_code>");
    expect(readFileSync(join(dir, "test", "url.test.ts"), "utf8")).toContain("kills mutant");
    expect(existsSyncVerdict(dir)).toBe(true);

    // 429 rate-limit handling + secret redaction
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 429,
        text: async () => "rate limit for Bearer sk-secret12345678",
      }) as Response),
    );
    const rateLimited = await backend.run({
      cwd: dir,
      targetFile: "src/url.ts",
      targetTestFile: "test/url.test.ts",
      prompt: "kill mutant 1",
      timeoutMs: 10_000,
    });
    expect(rateLimited.exitCode).toBe(1);
    expect(rateLimited.stderr).toContain("HTTP 429");
    expect(rateLimited.stderr).not.toContain("sk-secret12345678");

    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  test("TirionFixerBackend implements FixerBackend and wraps createOmegaTirionRunner", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-tirion-backend-"));
    const backend = new TirionFixerBackend(process.execPath);
    expect(backend.name).toBe("tirion");
    const res = await backend.run({
      cwd: dir,
      targetFile: "src/url.ts",
      targetTestFile: "test/url.test.ts",
      prompt: "test",
      promptFileRelative: "missing.md",
      timeoutMs: 5_000,
      model: "test-model",
    });
    expect(res.exitCode).not.toBe(0);
    expect(res.usage?.backend).toBe("tirion");
    rmSync(dir, { recursive: true, force: true });
  });

  test("redactSecrets and ledger spend helpers scrub tokens", () => {
    const raw =
      "ghp_abc123 ghs_def456 github_pat_xyz789 sk-proj-secret123 squ_sonar123 Bearer my.jwt.token";
    const redacted = redactSecrets(raw);
    expect(redacted).not.toContain("ghp_abc123");
    expect(redacted).not.toContain("ghs_def456");
    expect(redacted).not.toContain("github_pat_xyz789");
    expect(redacted).not.toContain("sk-proj-secret123");
    expect(redacted).not.toContain("squ_sonar123");
    expect(redacted).not.toContain("my.jwt.token");

    const dir = mkdtempSync(join(tmpdir(), "ms-ledger-"));
    appendLedgerEvent(dir, { type: "heartbeat", data: { msg: "token=ghp_secret123" } });
    recordSpendEvent(dir, {
      provider: "openai-compat",
      model: "gpt-4o-mini",
      usd: 0.01,
      stage: "fix",
      inputTokens: 100,
      outputTokens: 50,
      estimatedCostUsd: 0.01,
      backend: "openai-compat",
    });
    const events = readLedgerEvents(dir);
    expect(events).toHaveLength(2);
    expect(events[0].data.msg).toBe("token=[REDACTED]");
    expect(events[1].data.inputTokens).toBe(100);
    expect(events[1].data.backend).toBe("openai-compat");
    rmSync(dir, { recursive: true, force: true });
  });
});

function existsSyncVerdict(dir: string): boolean {
  try {
    return readFileSync(join(dir, ".mutant-shift-tmp", "verdict.json"), "utf8").includes("killed");
  } catch {
    return false;
  }
}
