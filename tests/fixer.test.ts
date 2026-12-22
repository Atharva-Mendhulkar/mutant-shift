import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { FileMemoryStore } from "@future-agi/omega-memory";
import { isSuspectedEquivalent, parseTirionVerdict, processCluster } from "../src/fixer.js";
import { readLedgerEvents } from "../src/ledger.js";
import type { Clock, GitClient, MutantCluster, ProcessRunner, TirionRunner } from "../src/types.js";

function makeCluster(): MutantCluster {
  return {
    file: "src/url.ts",
    batchHash: "abc1234567",
    brief: "Kill mutant at line 112",
    mutants: [
      {
        key: "deadbeefkey",
        file: "src/url.ts",
        startLine: 112,
        startCol: 12,
        endLine: 112,
        endCol: 47,
        mutatorName: "LogicalOperator",
        replacement: "this.hasProtocol || this.isAbsolute",
        status: "Survived",
        lane: "tier1_priority",
      },
    ],
  };
}

function makeGit(diffFiles: string[] = [], diffText = ""): GitClient & { resetCount: number } {
  return {
    resetCount: 0,
    async headSha() {
      return "sha1";
    },
    async checkoutBranch() {},
    async diffNameOnly() {
      return diffFiles;
    },
    async diffUnifiedZero() {
      return diffText;
    },
    async stageFiles() {},
    async commit() {},
    async pushForceWithLease() {},
    async resetHardClean() {
      this.resetCount += 1;
    },
    async applyPatch() {},
  };
}

const fakeClock: Clock = {
  now: () => new Date(1000),
  async sleep() {},
};

const noopRunner: ProcessRunner = {
  async run() {
    return { exitCode: 0, stdout: "", stderr: "" };
  },
};

describe("fixer outcome taxonomy", () => {
  test("INFRA_ERROR (timeout, crash, missing verdict, empty diff) never writes to omega-memory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-fixer-infra-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(repo, { recursive: true });
    const memoryStore = new FileMemoryStore(join(runs, "omega-memory.json"));
    const cluster = makeCluster();

    // 1. Timeout
    const timeoutTirion: TirionRunner = {
      async run() {
        return { exitCode: 1, stdout: "", stderr: "timeout", timedOut: true };
      },
    };
    const r1 = await processCluster({
      targetRepoDir: repo,
      runsDir: runs,
      cluster,
      memoryStore,
      git: makeGit(),
      runner: noopRunner,
      tirion: timeoutTirion,
      clock: fakeClock,
    });
    expect(r1.outcome).toBe("INFRA_ERROR");
    expect(existsSync(join(repo, ".mutant-shift-tmp"))).toBe(false);

    // 2. Exit 0 with empty diff -> INFRA_ERROR (never GUARD_REJECTED or SUSPECTED_EQUIVALENT)
    const emptyDiffTirion: TirionRunner = {
      async run({ cwd }) {
        writeFileSync(
          join(cwd, ".mutant-shift-tmp", `verdict-${cluster.batchHash}.json`),
          JSON.stringify({ status: "killed", summary: "done" }),
        );
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    const r2 = await processCluster({
      targetRepoDir: repo,
      runsDir: runs,
      cluster,
      memoryStore,
      git: makeGit([], ""),
      runner: noopRunner,
      tirion: emptyDiffTirion,
      clock: fakeClock,
    });
    expect(r2.outcome).toBe("INFRA_ERROR");
    expect(await isSuspectedEquivalent(memoryStore, "deadbeefkey")).toBe(false);

    rmSync(dir, { recursive: true, force: true });
  });

  test("gave_up writes SUSPECTED_EQUIVALENT to omega-memory (1-strike)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-fixer-equiv-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(repo, { recursive: true });
    const memoryStore = new FileMemoryStore(join(runs, "omega-memory.json"));
    const cluster = makeCluster();
    const git = makeGit();

    const gaveUpTirion: TirionRunner = {
      async run({ cwd }) {
        writeFileSync(
          join(cwd, ".mutant-shift-tmp", `verdict-${cluster.batchHash}.json`),
          JSON.stringify({ status: "gave_up", summary: "equivalent branch" }),
        );
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    const res = await processCluster({
      targetRepoDir: repo,
      runsDir: runs,
      cluster,
      memoryStore,
      git,
      runner: noopRunner,
      tirion: gaveUpTirion,
      clock: fakeClock,
    });
    expect(res.outcome).toBe("SUSPECTED_EQUIVALENT");
    expect(git.resetCount).toBe(1);
    expect(await isSuspectedEquivalent(memoryStore, "deadbeefkey")).toBe(true);

    rmSync(dir, { recursive: true, force: true });
  });

  test("suspected_bug reverts working tree and logs human-review entry without writing tests", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-fixer-bug-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(repo, { recursive: true });
    const memoryStore = new FileMemoryStore(join(runs, "omega-memory.json"));
    const cluster = makeCluster();
    const git = makeGit();

    const bugTirion: TirionRunner = {
      async run() {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            status: "suspected_bug",
            summary: "null deref in parse",
            bugLocation: "src/url.ts:112",
          }),
          stderr: "",
        };
      },
    };

    const res = await processCluster({
      targetRepoDir: repo,
      runsDir: runs,
      cluster,
      memoryStore,
      git,
      runner: noopRunner,
      tirion: bugTirion,
      clock: fakeClock,
    });
    expect(res.outcome).toBe("SUSPECTED_BUG");
    expect(git.resetCount).toBe(1);
    expect(await isSuspectedEquivalent(memoryStore, "deadbeefkey")).toBe(false);
    const events = readLedgerEvents(runs);
    expect(events.some((e) => e.data.outcome === "SUSPECTED_BUG")).toBe(true);

    expect(parseTirionVerdict(join(dir, "missing.json"), "not json")).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  test("non-zero 429 retries with backoff then fails over to TIRION_FALLBACK_MODEL without memory poisoning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-fixer-429-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(repo, { recursive: true });
    const memoryStore = new FileMemoryStore(join(runs, "omega-memory.json"));
    const cluster = makeCluster();
    const sleeps: number[] = [];
    const clock: Clock = {
      now: () => new Date(10_000),
      async sleep(ms) {
        sleeps.push(ms);
      },
    };
    const fallbackState = { stickyUntilMs: 0 };

    const modelsCalled: Array<string | undefined> = [];
    const tirion: TirionRunner = {
      async run({ model }) {
        modelsCalled.push(model);
        if (model === "ollama:qwen3.5:9b") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ status: "suspected_bug", summary: "ok via fallback" }),
            stderr: "",
          };
        }
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Error: 429 free-models-per-day exceeded",
        };
      },
    };

    const res = await processCluster({
      targetRepoDir: repo,
      runsDir: runs,
      cluster,
      memoryStore,
      git: makeGit(),
      runner: noopRunner,
      tirion,
      clock,
      fallbackModel: "ollama:qwen3.5:9b",
      fallbackState,
    });

    expect(res.outcome).toBe("SUSPECTED_BUG");
    expect(sleeps).toEqual([2000, 4000, 8000]);
    expect(modelsCalled).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      "ollama:qwen3.5:9b",
    ]);
    expect(fallbackState.activeModel).toBe("ollama:qwen3.5:9b");
    expect(fallbackState.stickyUntilMs).toBe(Number.MAX_SAFE_INTEGER);
    expect(await isSuspectedEquivalent(memoryStore, "deadbeefkey")).toBe(false);

    const events = readLedgerEvents(runs);
    expect(events.filter((e) => e.type === "rate_limit_backoff")).toHaveLength(3);
    expect(events.some((e) => e.type === "provider_fallback")).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test("processCluster supports FixerBackend and records spend usage in ledger", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-fixer-backend-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(repo, { recursive: true });
    const memoryStore = new FileMemoryStore(join(runs, "omega-memory.json"));
    const cluster = makeCluster();

    const res = await processCluster({
      targetRepoDir: repo,
      runsDir: runs,
      cluster,
      memoryStore,
      git: makeGit(),
      runner: noopRunner,
      backend: {
        name: "openai-compat",
        async run() {
          return {
            exitCode: 0,
            stdout: "",
            stderr: "",
            verdict: { status: "suspected_bug", summary: "bug via backend" },
            usage: {
              inputTokens: 120,
              outputTokens: 40,
              estimatedCostUsd: 0.0025,
              model: "gpt-4o-mini",
              backend: "openai-compat",
            },
          };
        },
      },
      clock: fakeClock,
    });

    expect(res.outcome).toBe("SUSPECTED_BUG");
    expect(res.usage?.estimatedCostUsd).toBe(0.0025);
    const events = readLedgerEvents(runs);
    const spend = events.find((e) => e.type === "spend");
    expect(spend?.data.inputTokens).toBe(120);
    expect(spend?.data.outputTokens).toBe(40);
    expect(spend?.data.backend).toBe("openai-compat");
    rmSync(dir, { recursive: true, force: true });
  });
});
