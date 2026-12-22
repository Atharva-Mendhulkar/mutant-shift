import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { detectDefaultBranch, publishFilePr } from "../src/gatekeeper.js";
import type { Clock, GitClient, ProcessRunner, SonarClient } from "../src/types.js";

function makeGit(sha = "head-sha-1"): GitClient & { pushed: string[] } {
  return {
    pushed: [],
    async headSha() {
      return sha;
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
    async pushForceWithLease(_cwd, branch) {
      this.pushed.push(branch);
    },
    async resetHardClean() {},
    async applyPatch() {},
  };
}

describe("gatekeeper", () => {
  test("pushes once, creates pending Draft PR, ignores 404/mismatched SHA, promotes only on OK + matching SHA", async () => {
    const runs = mkdtempSync(join(tmpdir(), "ms-gate-"));
    const git = makeGit("sha-match");
    const ghCalls: string[][] = [];

    const runner: ProcessRunner = {
      async run(_cmd, args) {
        ghCalls.push([...args]);
        if (args[1] === "list") return { exitCode: 0, stdout: "[]", stderr: "" };
        if (args[1] === "create") {
          return { exitCode: 0, stdout: "https://github.com/org/ufo/pull/12\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    let pollCount = 0;
    const sonar: SonarClient = {
      async getFileLineCoverages() {
        return [];
      },
      async getPrQualityGate() {
        pollCount += 1;
        if (pollCount === 1) return { status: "PENDING" };
        if (pollCount === 2) return { status: "OK", commitSha: "stale-sha" };
        return { status: "OK", commitSha: "sha-match" };
      },
    };

    let nowMs = 0;
    const clock: Clock = {
      now: () => new Date(nowMs),
      async sleep(ms) {
        nowMs += ms;
      },
    };

    const res = await publishFilePr({
      targetRepoDir: runs,
      runsDir: runs,
      file: "src/url.ts",
      branch: "mutant-shift/url",
      githubRepo: "org/ufo",
      sonarProjectKey: "org_ufo",
      baselineScore: 75.56,
      afterScore: 80.0,
      killedCount: 2,
      git,
      runner,
      sonar,
      clock,
    });

    expect(git.pushed).toEqual(["mutant-shift/url"]);
    expect(pollCount).toBe(3);
    expect(res.promoted).toBe(true);
    expect(res.gateStatus).toBe("OK");

    const createCall = ghCalls.find((c) => c[1] === "create")!;
    expect(createCall).toContain("--draft");
    expect(createCall[createCall.indexOf("--body") + 1]).toContain("**SonarQube Gate:** Pending");

    const editCall = ghCalls.find((c) => c[1] === "edit")!;
    expect(editCall[editCall.indexOf("--body") + 1]).toContain("**SonarQube Gate:** OK");

    expect(ghCalls.some((c) => c[1] === "ready")).toBe(true);
    rmSync(runs, { recursive: true, force: true });
  });

  test("reuses existing PR via gh pr list and leaves Draft if gate returns ERROR", async () => {
    const runs = mkdtempSync(join(tmpdir(), "ms-gate-err-"));
    const git = makeGit("sha-2");
    const ghCalls: string[][] = [];

    const runner: ProcessRunner = {
      async run(_cmd, args) {
        ghCalls.push([...args]);
        if (args[1] === "list") {
          return {
            exitCode: 0,
            stdout: JSON.stringify([{ number: 99, url: "https://github.com/org/ufo/pull/99" }]),
            stderr: "",
          };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    const sonar: SonarClient = {
      async getFileLineCoverages() {
        return [];
      },
      async getPrQualityGate() {
        return { status: "ERROR", commitSha: "sha-2" };
      },
    };

    const clock: Clock = { now: () => new Date(0), async sleep() {} };

    const res = await publishFilePr({
      targetRepoDir: runs,
      runsDir: runs,
      file: "src/parse.ts",
      branch: "mutant-shift/parse",
      githubRepo: "org/ufo",
      sonarProjectKey: "org_ufo",
      baselineScore: 86,
      afterScore: 88,
      killedCount: 1,
      git,
      runner,
      sonar,
      clock,
    });

    expect(res.prNumber).toBe(99);
    expect(res.promoted).toBe(false);
    expect(res.gateStatus).toBe("ERROR");
    expect(ghCalls.some((c) => c[1] === "create")).toBe(false);
    expect(ghCalls.some((c) => c[1] === "ready")).toBe(false);
    rmSync(runs, { recursive: true, force: true });
  });

  test("supports gate='none' (draft only) and gate='ci' (polls gh pr checks and promotes) + baseBranch", async () => {
    const runs = mkdtempSync(join(tmpdir(), "ms-gate-modes-"));
    const git = makeGit("sha-ci");
    const ghCalls: string[][] = [];

    let checksPoll = 0;
    const runner: ProcessRunner = {
      async run(_cmd, args) {
        ghCalls.push([...args]);
        if (args[1] === "list") return { exitCode: 0, stdout: "[]", stderr: "" };
        if (args[1] === "create") {
          return { exitCode: 0, stdout: "https://github.com/org/ufo/pull/15\n", stderr: "" };
        }
        if (args[1] === "checks") {
          checksPoll += 1;
          return {
            exitCode: 0,
            stdout: JSON.stringify([
              { name: "test", state: checksPoll === 1 ? "PENDING" : "SUCCESS", bucket: checksPoll === 1 ? "pending" : "pass" },
            ]),
            stderr: "",
          };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    let nowMs = 0;
    const clock: Clock = {
      now: () => new Date(nowMs),
      async sleep(ms) {
        nowMs += ms;
      },
    };

    const draftRes = await publishFilePr({
      targetRepoDir: runs,
      runsDir: runs,
      file: "src/url.ts",
      branch: "mutant-shift/url",
      githubRepo: "org/ufo",
      sonarProjectKey: "",
      baselineScore: 70,
      afterScore: 80,
      killedCount: 2,
      git,
      runner,
      clock,
      gate: "none",
      baseBranch: "develop",
    });
    expect(draftRes.gateStatus).toBe("DRAFT_ONLY");
    expect(draftRes.promoted).toBe(false);
    const createCall = ghCalls.find((c) => c[1] === "create")!;
    expect(createCall[createCall.indexOf("--base") + 1]).toBe("develop");

    const ciRes = await publishFilePr({
      targetRepoDir: runs,
      runsDir: runs,
      file: "src/url.ts",
      branch: "mutant-shift/url",
      githubRepo: "org/ufo",
      sonarProjectKey: "",
      baselineScore: 70,
      afterScore: 80,
      killedCount: 2,
      git,
      runner,
      clock,
      gate: "ci",
    });
    expect(checksPoll).toBe(2);
    expect(ciRes.gateStatus).toBe("OK");
    expect(ciRes.promoted).toBe(true);
    expect(ghCalls.some((c) => c[1] === "ready")).toBe(true);

    rmSync(runs, { recursive: true, force: true });
  });

  test("detectDefaultBranch parses origin/HEAD and falls back to main", async () => {
    const masterRunner: ProcessRunner = {
      async run() {
        return { exitCode: 0, stdout: "refs/remotes/origin/master\n", stderr: "" };
      },
    };
    expect(await detectDefaultBranch(masterRunner, ".")).toBe("master");

    const failRunner: ProcessRunner = {
      async run() {
        return { exitCode: 1, stdout: "", stderr: "no origin/HEAD" };
      },
    };
    expect(await detectDefaultBranch(failRunner, ".")).toBe("main");
  });
});
