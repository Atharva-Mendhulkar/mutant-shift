import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { readLedgerEvents, withRateLimitBackoff } from "../src/ledger.js";
import { parseCliArgs } from "../src/index.js";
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

  test("parseCliArgs parses --shift-hours, --cluster-delay-ms, --round-cooldown-ms with defaults", () => {
    const singlePass = parseCliArgs(["--mode", "live"]);
    expect(singlePass.shiftHours).toBeUndefined();
    expect(singlePass.clusterDelayMs).toBe(0);
    expect(singlePass.roundCooldownMs).toBe(0);

    const timed = parseCliArgs(["--mode", "live", "--shift-hours", "6"]);
    expect(timed.shiftHours).toBe(6);
    expect(timed.clusterDelayMs).toBe(30_000);
    expect(timed.roundCooldownMs).toBe(180_000);

    const custom = parseCliArgs([
      "--mode",
      "live",
      "--shift-hours",
      "2",
      "--cluster-delay-ms",
      "1000",
      "--round-cooldown-ms",
      "5000",
    ]);
    expect(custom.shiftHours).toBe(2);
    expect(custom.clusterDelayMs).toBe(1000);
    expect(custom.roundCooldownMs).toBe(5000);
  });

  test("multi-pass shift-hours loop emits round_complete, skips resolved clusters, and never calls publishFilePr when killedTotal=0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-shift-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "reports", "mutation"), { recursive: true });
    writeFileSync(join(repo, "src", "url.ts"), "export const a = 1;\n", "utf8");

    let nowMs = 0;
    const sleeps: number[] = [];
    const clock: Clock = {
      now: () => new Date(nowMs),
      async sleep(ms) {
        sleeps.push(ms);
        nowMs += ms;
      },
    };

    let ghCalls = 0;
    let tirionCalls = 0;
    const runner: ProcessRunner = {
      async run(cmd, args) {
        if (cmd === "gh") ghCalls += 1;
        if (args.includes("stryker")) {
          writeFileSync(
            join(repo, "reports", "mutation", "mutation.json"),
            JSON.stringify({
              files: {
                "src/url.ts": {
                  mutants: [
                    {
                      mutatorName: "LogicalOperator",
                      replacement: "a || b",
                      status: "Survived",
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

    process.env.TARGET_GITHUB_REPO = "org/ufo";
    const res = await runMutantShift({
      mode: "live",
      targetRepoDir: repo,
      runsDir: runs,
      maxFiles: 1,
      shiftHours: 0.001, // 3600 ms
      clusterDelayMs: 500,
      roundCooldownMs: 2000,
      deps: {
        runner,
        git,
        tirion: {
          async run() {
            tirionCalls += 1;
            return {
              exitCode: 0,
              stdout: JSON.stringify({ status: "suspected_bug", summary: "real bug" }),
              stderr: "",
            };
          },
        },
        clock,
      },
    });
    delete process.env.TARGET_GITHUB_REPO;

    expect(res.status).toBe("succeeded");
    // Round 1 resolved the cluster as SUSPECTED_BUG; Round 2 skipped it; Round 2 ended at 3600ms.
    expect(tirionCalls).toBe(1);
    expect(ghCalls).toBe(0);
    const events = readLedgerEvents(runs);
    const roundEvents = events.filter(
      (e) => e.type === "heartbeat" && e.data.stage === "round_complete",
    );
    expect(roundEvents.length).toBeGreaterThanOrEqual(2);
    expect(roundEvents[0].data.round).toBe(1);
    rmSync(dir, { recursive: true, force: true });
  });

  test("repeat: false stops early, openPr: false skips PRs/branch checkout, and maxCostUsd/maxTokens stops cluster loop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-shift-m3-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "reports", "mutation"), { recursive: true });
    writeFileSync(join(repo, "src", "url.ts"), "export const a = 1;\n", "utf8");

    let checkoutCalls = 0;
    let ghCalls = 0;
    let backendCalls = 0;
    const runner: ProcessRunner = {
      async run(cmd, args) {
        if (cmd === "gh") ghCalls += 1;
        if (args.includes("stryker")) {
          writeFileSync(
            join(repo, "reports", "mutation", "mutation.json"),
            JSON.stringify({
              files: {
                "src/url.ts": {
                  mutants: [
                    {
                      mutatorName: "LogicalOperator",
                      replacement: "a || b",
                      status: "Survived",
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
      async checkoutBranch() { checkoutCalls += 1; },
      async diffNameOnly() { return ["test/url.test.ts"]; },
      async diffUnifiedZero() { return "+++ b/test/url.test.ts\n+expect(1).toBe(1);"; },
      async stageFiles() {},
      async commit() {},
      async pushForceWithLease() {},
      async resetHardClean() {},
      async applyPatch() {},
    };

    process.env.TARGET_GITHUB_REPO = "org/ufo";
    const res = await runMutantShift({
      mode: "live",
      targetRepoDir: repo,
      runsDir: runs,
      maxFiles: 1,
      shiftHours: 1,
      clusterDelayMs: 0,
      roundCooldownMs: 1000,
      openPr: false,
      repeat: false,
      maxCostUsd: 0.01,
      deps: {
        runner,
        git,
        backend: {
          name: "openai-compat",
          async run() {
            backendCalls += 1;
            return {
              exitCode: 0,
              stdout: "",
              stderr: "",
              verdict: { status: "suspected_bug", summary: "bug" },
              usage: {
                inputTokens: 100,
                outputTokens: 50,
                estimatedCostUsd: 0.02,
                backend: "openai-compat",
              },
            };
          },
        },
        clock: { now: () => new Date(0), async sleep() {} },
      },
    });
    delete process.env.TARGET_GITHUB_REPO;

    expect(res.status).toBe("succeeded");
    expect(checkoutCalls).toBe(0);
    expect(ghCalls).toBe(0);
    expect(backendCalls).toBe(1);
    const roundEvents = readLedgerEvents(runs).filter(
      (e) => e.type === "heartbeat" && e.data.stage === "round_complete",
    );
    // Round 1 resolved cluster and stopped early without looping for 1h.
    expect(roundEvents).toHaveLength(1);
    rmSync(dir, { recursive: true, force: true });
  });
});
