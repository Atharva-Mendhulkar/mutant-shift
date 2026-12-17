import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { readLedgerEvents, withRateLimitBackoff } from "../src/ledger.js";
import { runMutantShift } from "../src/workflow.js";
import type { Clock, GitClient, ProcessRunner } from "../src/types.js";
import type { FileCoverageEntry } from "../src/types.js";

describe("workflow & backoff", () => {
  test("withRateLimitBackoff retries 429 with exponential backoff without blacklisting", async () => {
    const runs = mkdtempSync(join(tmpdir(), "ms-429-"));
    const sleeps: number[] = [];
    const clock: Clock = {
      now: () => new Date(0),
      async sleep(ms) {
        sleeps.push(ms);
      },
    };

    let calls = 0;
    const out = await withRateLimitBackoff(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("HTTP 429 rate limit");
        return "ok";
      },
      runs,
      clock,
    );
    expect(out).toBe("ok");
    expect(sleeps).toEqual([2000, 4000]);
    rmSync(runs, { recursive: true, force: true });
  });

  test("offline-drill runs cleanly with Omega FileWorkflowRunStore and injected fakes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-wf-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "reports", "mutation"), { recursive: true });
    writeFileSync(join(repo, "src", "url.ts"), "export const a = 1;\n", "utf8");

    const patchPath = join(dir, "fix.diff");
    writeFileSync(patchPath, "dummy", "utf8");

    let strykerCalls = 0;
    const runner: ProcessRunner = {
      async run(_cmd, args) {
        if (args.includes("stryker")) {
          strykerCalls += 1;
          const status = strykerCalls % 2 === 1 ? "Survived" : "Killed";
          writeFileSync(
            join(repo, "reports", "mutation", "mutation.json"),
            JSON.stringify({
              files: {
                "src/url.ts": {
                  mutants: [
                    {
                      mutatorName: "LogicalOperator",
                      replacement: "a || b",
                      status,
                      location: { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } },
                    },
                  ],
                },
              },
            }),
          );
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    const git: GitClient = {
      async headSha() {
        return "sha1";
      },
      async checkoutBranch() {},
      async diffNameOnly() {
        return ["test/url.test.ts"];
      },
      async diffUnifiedZero() {
        return "+++ b/test/url.test.ts\n+expect(1).toBe(1);";
      },
      async stageFiles() {},
      async commit() {},
      async pushForceWithLease() {},
      async resetHardClean() {},
      async applyPatch() {},
    };

    const res = await runMutantShift({
      mode: "offline-drill",
      targetRepoDir: repo,
      runsDir: runs,
      maxFiles: 1,
      offlinePatchPath: patchPath,
      deps: { runner, git, clock: { now: () => new Date(0), async sleep() {} } },
    });

    expect(res.status).toBe("succeeded");
    expect(existsSync(join(runs, "omega-runs.json"))).toBe(true);
    expect(existsSync(res.mdPath)).toBe(true);
    expect(existsSync(res.htmlPath)).toBe(true);
    const drillEvents = readLedgerEvents(runs);
    expect(drillEvents.some((e) => e.type === "stryker_baseline")).toBe(true);
    expect(drillEvents.some((e) => e.type === "cluster_outcome" && e.data.outcome === "KILLED")).toBe(true);

    // Also verify live mode with PR publish path
    process.env.TARGET_GITHUB_REPO = "org/ufo";
    process.env.SONAR_PROJECT_KEY = "org_ufo";
    const liveRes = await runMutantShift({
      mode: "live",
      targetRepoDir: repo,
      runsDir: runs,
      maxFiles: 1,
      deps: {
        runner: {
          async run(cmd, args) {
            if (cmd === "gh" && args[1] === "list") return { exitCode: 0, stdout: "[]", stderr: "" };
            if (cmd === "gh" && args[1] === "create") {
              return { exitCode: 0, stdout: "https://github.com/org/ufo/pull/1\n", stderr: "" };
            }
            return runner.run(cmd, args);
          },
        },
        git,
        tirion: {
          async run() {
            return {
              exitCode: 0,
              stdout: JSON.stringify({ status: "killed", summary: "killed" }),
              stderr: "",
            };
          },
        },
        sonar: {
          async getFileLineCoverages() {
            return [{ file: "src/url.ts", lineCoverage: 95 }];
          },
          async getPrQualityGate() {
            return { status: "OK", commitSha: "sha1" };
          },
        },
        clock: { now: () => new Date(0), async sleep() {} },
      },
    });
    expect(liveRes.status).toBe("succeeded");
    delete process.env.TARGET_GITHUB_REPO;
    delete process.env.SONAR_PROJECT_KEY;

    rmSync(dir, { recursive: true, force: true });
  });

  test("Omega inputFrom wrapping: scout output wrapped as { content: ... } for mutate_and_fix", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-wrap-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "reports", "mutation"), { recursive: true });
    writeFileSync(join(repo, "src", "url.ts"), "export const a = 1;\n", "utf8");

    const patchPath = join(dir, "fix.diff");
    writeFileSync(patchPath, "dummy", "utf8");

    let strykerCount = 0;
    const runner: ProcessRunner = {
      async run(_cmd, args) {
        if (args.includes("stryker")) {
          strykerCount += 1;
          const status = strykerCount === 1 ? "Survived" : "Killed";
          writeFileSync(
            join(repo, "reports", "mutation", "mutation.json"),
            JSON.stringify({
              files: {
                "src/url.ts": {
                  mutants: [
                    {
                      mutatorName: "LogicalOperator",
                      replacement: "a || b",
                      status,
                      location: { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } },
                    },
                  ],
                },
              },
            }),
          );
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    const git: GitClient = {
      async headSha() { return "sha1"; },
      async checkoutBranch() {},
      async diffNameOnly() { return ["test/url.test.ts"]; },
      async diffUnifiedZero() { return "+++ b/test/url.test.ts\n+expect(1).toBe(1);"; },
      async stageFiles() {},
      async commit() {},
      async pushForceWithLease() {},
      async resetHardClean() {},
      async applyPatch() {},
    };

    const res = await runMutantShift({
      mode: "offline-drill",
      targetRepoDir: repo,
      runsDir: runs,
      maxFiles: 1,
      offlinePatchPath: patchPath,
      deps: { runner, git, clock: { now: () => new Date(0), async sleep() {} } },
    });

    expect(res.status).toBe("succeeded");
    const events = readLedgerEvents(runs);
    const scoutEvent = events.find((e) => e.type === "scout_completed");
    const clusterEvent = events.find((e) => e.type === "cluster_outcome");
    expect(scoutEvent).toBeDefined();
    expect(clusterEvent).toBeDefined();
    // The fact that cluster_outcome exists with KILLED means the wrapped payload was correctly handled
    expect(clusterEvent?.data.outcome).toBe("KILLED");

    rmSync(dir, { recursive: true, force: true });
  });
});
