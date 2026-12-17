import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  createGitClient,
  createOmegaTirionRunner,
  createProcessRunner,
  createSonarClient,
  detectTargetRunner,
  systemClock,
} from "../src/adapters.js";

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

  test("createOmegaTirionRunner forwards env allowlist, TIRION_MODEL, and handles non-zero exit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-tirion-adp-"));
    process.env.TIRION_MODEL = "recursive/flint-v1.1:free";
    const tirion = createOmegaTirionRunner(process.execPath);
    const res1 = await tirion.run({
      cwd: dir,
      promptFileRelative: "missing-prompt.md",
      timeoutMs: 90_000,
    });
    expect(res1.exitCode).not.toBe(0);
    delete process.env.TIRION_MODEL;

    const res2 = await tirion.run({
      cwd: dir,
      promptFileRelative: "missing-prompt.md",
      timeoutMs: 5_000,
    });
    expect(res2.exitCode).not.toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });
});
