import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { publishFilePr } from "../src/gatekeeper.js";
import { parseCliArgs } from "../src/index.js";
import { appendLedgerEvent, writeJsonAtomic } from "../src/ledger.js";
import { reconcileOnStartup, registerActivePid } from "../src/reconciler.js";
import { generateMorningReport } from "../src/report.js";
import { isEligibleSourceFile, rankFilesByCoverage } from "../src/scout.js";
import { deterministicClusters } from "../src/triage.js";
import { createOmegaTirionRunner } from "../src/adapters.js";
import type { Clock, GitClient, ProcessRunner, SonarClient } from "../src/types.js";

function makeFakeGit(): GitClient & { readonly resetCalls: number } {
  let resetCalls = 0;
  return {
    get resetCalls() {
      return resetCalls;
    },
    async headSha() {
      return "abc123def";
    },
    async checkoutBranch() {},
    async diffNameOnly() {
      return [];
    },
    async diffUnifiedZero() {
      return "";
    },
    async stageFiles() {},
    async commit() {},
    async pushForceWithLease() {},
    async resetHardClean() {
      resetCalls += 1;
    },
    async applyPatch() {},
  };
}

describe("scout", () => {
  test("excludes barrels/tests/dts and sorts by coverage descending", () => {
    expect(isEligibleSourceFile("src/index.ts")).toBe(false);
    expect(isEligibleSourceFile("src/foo.test.ts")).toBe(false);
    expect(isEligibleSourceFile("src/punycode.ts")).toBe(true);

    const ranked = rankFilesByCoverage(
      ["src/a.ts", "src/b.ts"],
      [
        { file: "src/a.ts", lineCoverage: 80 },
        { file: "src/b.ts", lineCoverage: 95 },
      ],
    );
    expect(ranked.map((r) => r.file)).toEqual(["src/b.ts", "src/a.ts"]);
  });
});

describe("reconciler", () => {
  test("kills only matching non-reused PGIDs and cleans .stryker-tmp", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-reconcile-"));
    const target = join(dir, "target");
    const runs = join(dir, "runs");
    mkdirSync(join(target, ".stryker-tmp"), { recursive: true });

    const killed: number[] = [];
    const inspector = {
      readProcessMeta(pid: number) {
        if (pid === 4242) return { startTime: "1000", cmdline: "npx stryker run" };
        if (pid === 9999) return { startTime: "2000", cmdline: "unrelated-proc" };
        return undefined;
      },
      killProcessGroup(pgid: number) {
        killed.push(pgid);
      },
    };

    registerActivePid(runs, 4242, "stryker:src/url.ts", inspector);
    writeJsonAtomic(join(runs, "active-pids.json"), [
      { pid: 4242, pgid: 4242, startTime: "1000", cmdline: "npx stryker run", label: "stryker" },
      { pid: 9999, pgid: 9999, startTime: "1000", cmdline: "npx stryker run", label: "reused" },
    ]);

    const git = makeFakeGit();
    const res = await reconcileOnStartup(target, runs, git, inspector);
    expect(res.killedPgids).toEqual([4242]);
    expect(killed).toEqual([4242]);
    expect(res.cleanedTmp).toBe(true);
    expect(git.resetCalls).toBe(1);

    rmSync(dir, { recursive: true, force: true });
  });
});

describe("gatekeeper & report", () => {
  test("promotes PR only when SonarQube gate is OK on matching SHA and renders report", async () => {
    const runs = mkdtempSync(join(tmpdir(), "ms-report-"));
    const git = makeFakeGit();
    const runner: ProcessRunner = {
      async run(_cmd, args) {
        if (args[0] === "pr" && args[1] === "list") return { exitCode: 0, stdout: "[]", stderr: "" };
        if (args[0] === "pr" && args[1] === "create") {
          return { exitCode: 0, stdout: "https://github.com/org/ufo/pull/7\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    const sonar: SonarClient = {
      async getFileLineCoverages() {
        return [];
      },
      async getPrQualityGate() {
        return { status: "OK", commitSha: "abc123def" };
      },
    };
    const clock: Clock = {
      now: () => new Date(1000),
      async sleep() {},
    };

    const pr = await publishFilePr({
      targetRepoDir: runs,
      runsDir: runs,
      file: "src/url.ts",
      branch: "mutant-shift/url",
      githubRepo: "org/ufo",
      sonarProjectKey: "org_ufo",
      baselineScore: 75.56,
      afterScore: 76.67,
      killedCount: 1,
      git,
      runner,
      sonar,
      clock,
    });
    expect(pr.promoted).toBe(true);
    expect(pr.gateStatus).toBe("OK");

    appendLedgerEvent(runs, { type: "spend", data: { usd: 0.042, provider: "anthropic" } });
    const { mdPath, htmlPath } = generateMorningReport(runs);
    const md = readFileSync(mdPath, "utf8");
    expect(md).toContain("PR #7");
    expect(md).toContain("$0.0420");
    expect(readFileSync(htmlPath, "utf8")).toContain("<!doctype html>");

    const clusters = deterministicClusters("src/url.ts", []);
    expect(clusters).toEqual([]);

    const cliOpts = parseCliArgs(["--mode", "offline-drill", "--file", "src/url.ts", "--max-files", "2"]);
    expect(cliOpts.mode).toBe("offline-drill");
    expect(cliOpts.targetFile).toBe("src/url.ts");
    expect(cliOpts.maxFiles).toBe(2);

    rmSync(runs, { recursive: true, force: true });
  });
});

describe("Tirion runner env sanitization", () => {
  test("SONAR_TOKEN, GITHUB_TOKEN, GH_TOKEN are never passed to child process", async () => {
    // Save original env
    const originalEnv = { ...process.env };
    // Set privileged tokens
    process.env.SONAR_TOKEN = "sonar-secret";
    process.env.GITHUB_TOKEN = "github-secret";
    process.env.GH_TOKEN = "gh-secret";
    // Set allowed env vars
    process.env.HOME = "/home/test";
    process.env.PATH = "/usr/bin:/bin";
    process.env.TIRION_CUSTOM = "custom-value";
    process.env.ANTHROPIC_API_KEY = "anthropic-key";

    let capturedEnv: Record<string, string> | undefined;
    const mockRunner = {
      async run({ profile }: { profile: { env: Record<string, string> } }) {
        capturedEnv = profile.env;
        return { exitCode: 0, stdout: "{}", stderr: "", timedOut: false };
      },
    };

    // We need to test the env filtering logic. Since createOmegaTirionRunner uses CommandSubagentRunner
    // internally, we'll test by creating a runner and checking the profile env.
    // For this test, we'll directly test the filtering logic by importing and calling a helper.
    // But since the filtering is inline, we'll test via a mock CommandSubagentRunner.
    // Instead, let's verify the filtering by checking what createOmegaTirionRunner would produce.

    // Re-import to get fresh module with modified env
    vi.resetModules();
    const { createOmegaTirionRunner: createRunner } = await import("../src/adapters.js");
    const tirion = createRunner();

    // Mock the CommandSubagentRunner.run to capture the profile
    const { CommandSubagentRunner } = await import("@future-agi/omega-core");
    const originalRun = CommandSubagentRunner.prototype.run;
    CommandSubagentRunner.prototype.run = async function (options: { profile: { env: Record<string, string> } }) {
      capturedEnv = options.profile.env;
      return { exitCode: 0, stdout: "{}", stderr: "", timedOut: false };
    };

    try {
      await tirion.run({ cwd: ".", promptFileRelative: "test.md", timeoutMs: 60_000 });
      expect(capturedEnv).toBeDefined();
      expect(capturedEnv!.SONAR_TOKEN).toBeUndefined();
      expect(capturedEnv!.GITHUB_TOKEN).toBeUndefined();
      expect(capturedEnv!.GH_TOKEN).toBeUndefined();
      // Allowed vars should be present
      expect(capturedEnv!.HOME).toBe("/home/test");
      expect(capturedEnv!.PATH).toBe("/usr/bin:/bin");
      expect(capturedEnv!.TIRION_CUSTOM).toBe("custom-value");
      expect(capturedEnv!.ANTHROPIC_API_KEY).toBe("anthropic-key");
    } finally {
      CommandSubagentRunner.prototype.run = originalRun;
      // Restore original env
      process.env = originalEnv;
    }
  });
});
