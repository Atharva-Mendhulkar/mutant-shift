import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { publishFilePr } from "../src/gatekeeper.js";
import { appendLedgerEvent, writeJsonAtomic } from "../src/ledger.js";
import { reconcileOnStartup, registerActivePid } from "../src/reconciler.js";
import { generateMorningReport } from "../src/report.js";
import { isEligibleSourceFile, rankFilesByCoverage } from "../src/scout.js";
import { deterministicClusters } from "../src/triage.js";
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

    rmSync(runs, { recursive: true, force: true });
  });
});
