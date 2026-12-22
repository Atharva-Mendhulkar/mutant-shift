import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileMemoryStore } from "@future-agi/omega-memory";
import { runDiffGuardAndProof } from "./guard.js";
import { appendLedgerEvent, recordSpendEvent, withRateLimitBackoff } from "./ledger.js";
import type {
  Clock,
  ClusterOutcome,
  FixerBackend,
  FixerUsage,
  GitClient,
  MutantCluster,
  MutantRecord,
  ProcessRunner,
  TirionRunner,
  TirionVerdict,
} from "./types.js";

const PROMPT_DIR_REL = ".mutant-shift-tmp";
const RATE_LIMIT_RE = /429|rate.?limit|too many requests|quota|exhausted|credits|free-models-per-day/i;
const DAILY_LIMIT_RE = /free-models-per-day|daily|quota|credits/i;

export interface FallbackState {
  activeModel?: string;
  stickyUntilMs: number;
}

export function isRateLimitOutput(stdout: string, stderr: string): boolean {
  return RATE_LIMIT_RE.test(`${stdout}\n${stderr}`);
}

export async function isClusterResolved(
  memoryStore: FileMemoryStore,
  batchHash: string,
): Promise<boolean> {
  const records = await memoryStore.list("global");
  return records.some((r) => r.tags?.includes(`cluster:${batchHash}`));
}

export async function recordResolvedCluster(
  memoryStore: FileMemoryStore,
  batchHash: string,
  file: string,
  outcome: ClusterOutcome,
): Promise<void> {
  await memoryStore.put({
    scope: "global",
    kind: "semantic",
    content: `Resolved cluster ${batchHash} in ${file}: ${outcome}`,
    tags: ["RESOLVED_CLUSTER", file, `cluster:${batchHash}`],
    importance: 0.7,
    metadata: { batchHash, file, outcome },
  });
}

export function parseTirionVerdict(verdictPath: string, stdout: string): TirionVerdict | undefined {
  let raw = "";
  if (existsSync(verdictPath)) {
    raw = readFileSync(verdictPath, "utf8").trim();
  } else {
    const start = stdout.indexOf("{");
    const end = stdout.lastIndexOf("}");
    if (start !== -1 && end > start) {
      raw = stdout.slice(start, end + 1);
    }
  }
  if (!raw) return undefined;

  try {
    const parsed = JSON.parse(raw) as Partial<TirionVerdict>;
    if (
      parsed.status === "killed" ||
      parsed.status === "suspected_bug" ||
      parsed.status === "gave_up"
    ) {
      return {
        status: parsed.status,
        summary: typeof parsed.summary === "string" ? parsed.summary : "",
        testFiles: Array.isArray(parsed.testFiles) ? parsed.testFiles : undefined,
        bugLocation: typeof parsed.bugLocation === "string" ? parsed.bugLocation : undefined,
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function isSuspectedEquivalent(
  memoryStore: FileMemoryStore,
  mutantKey: string,
): Promise<boolean> {
  const records = await memoryStore.list("global");
  return records.some((r) => r.tags?.includes(`key:${mutantKey}`));
}

export async function recordSuspectedEquivalent(
  memoryStore: FileMemoryStore,
  mutantKey: string,
  file: string,
  reason: string,
): Promise<void> {
  await memoryStore.put({
    scope: "global",
    kind: "semantic",
    content: `SUSPECTED_EQUIVALENT mutant ${mutantKey} in ${file}: ${reason}`,
    tags: ["SUSPECTED_EQUIVALENT", file, `key:${mutantKey}`],
    importance: 0.8,
    metadata: { mutantKey, file, status: "SUSPECTED_EQUIVALENT" },
  });
}

function buildMutantDetails(cluster: MutantCluster, targetRepoDir: string): string {
  const sourceFilePath = join(targetRepoDir, cluster.file);
  let sourceContent = "";
  try {
    sourceContent = readFileSync(sourceFilePath, "utf8");
  } catch {
    sourceContent = "<could not read source file>";
  }
  const sourceLines = sourceContent.split("\n");

  return cluster.mutants
    .map((m: MutantRecord, idx: number) => {
      const startLine = Math.max(1, m.startLine);
      const endLine = Math.min(sourceLines.length, m.endLine);
      const snippetStart = Math.max(0, startLine - 3);
      const snippetEnd = Math.min(sourceLines.length, endLine + 2);
      const snippet = sourceLines.slice(snippetStart, snippetEnd).join("\n");
      const originalLine = sourceLines[startLine - 1] ?? "<line out of range>";
      return [
        `Mutant ${idx + 1}:`,
        `  Key: ${m.key}`,
        `  Location: ${cluster.file}:${m.startLine}:${m.startCol}-${m.endLine}:${m.endCol}`,
        `  Mutator: ${m.mutatorName}`,
        `  Original line: ${originalLine.trim()}`,
        `  Replacement: ${m.replacement}`,
        `  Diff: ${originalLine.trim()} -> ${m.replacement}`,
        `  Context (lines ${snippetStart + 1}-${snippetEnd}):`,
        snippet.split("\n").map((l, i) => `    ${snippetStart + i + 1}: ${l}`).join("\n"),
      ].join("\n");
    })
    .join("\n\n");
}

function determineTargetTestFile(cluster: MutantCluster, targetRepoDir: string): string {
  const baseName = cluster.file.replace(/^src\//, "").replace(/\.ts$/, "");
  const candidateTestPaths = [`test/${baseName}.test.ts`, `tests/${baseName}.test.ts`];
  let targetTestFile = candidateTestPaths[0];
  for (const candidate of candidateTestPaths) {
    if (existsSync(join(targetRepoDir, candidate))) {
      targetTestFile = candidate;
      break;
    }
  }
  return targetTestFile;
}

function buildTirionPrompt(
  cluster: MutantCluster,
  verdictRelPath: string,
  targetRepoDir: string,
): string {
  const targetTestFile = determineTargetTestFile(cluster, targetRepoDir);
  const mutantDetails = buildMutantDetails(cluster, targetRepoDir);

  return [
    `You are fixing surviving mutation-testing mutants in ${cluster.file}.`,
    `Target test file: ${targetTestFile} (ONLY edit this file; do NOT explore other files).`,
    `Rules:`,
    `1. ONLY add or update tests under test/ or tests/. NEVER modify src/ production files.`,
    `2. NEVER use .skip, .only, .todo, NOSONAR, snapshots, or weak-only matchers (toBeDefined/toBeTruthy/not.toBeNull).`,
    `3. Write your final JSON verdict to ${verdictRelPath} with schema:`,
    `   {"status":"killed"|"suspected_bug"|"gave_up","summary":"...","bugLocation":"optional"}`,
    `4. If a mutant reveals a real production bug, do NOT write a bug-pinning test; return status "suspected_bug".`,
    `5. If mutants are equivalent, return status "gave_up".`,
    `6. Run \`pnpm exec vitest run ${targetTestFile}\` ONCE (never use the \`timeout\` shell command) and write the verdict JSON immediately once tests pass.`,
    ``,
    `MUTANT DETAILS (source snippets + exact diffs):`,
    mutantDetails,
    ``,
    `STRICT 4-STEP LOOP - DO NOT DEVIATE:`,
    `1. READ the target test file (${targetTestFile}).`,
    `2. ADD focused behavioral assertions that kill the listed mutants (or identify a real production bug WITHOUT editing source code).`,
    `3. RUN \`pnpm exec vitest run ${targetTestFile}\` ONCE to confirm green.`,
    `4. IMMEDIATELY output the required JSON verdict (killed | suspected_bug | gave_up) to ${verdictRelPath} and STOP.`,
    ``,
    `Do not read other files. Do not run extra commands. Do not ramble. Follow the 4 steps and exit.`,
  ].join("\n");
}

function cleanupTempDir(targetRepoDir: string): void {
  const tmpDir = join(targetRepoDir, PROMPT_DIR_REL);
  if (existsSync(tmpDir)) {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function processCluster(options: {
  readonly targetRepoDir: string;
  readonly runsDir: string;
  readonly cluster: MutantCluster;
  readonly memoryStore: FileMemoryStore;
  readonly git: GitClient;
  readonly runner: ProcessRunner;
  readonly tirion?: TirionRunner;
  readonly backend?: FixerBackend;
  readonly clock: Clock;
  readonly offlinePatchPath?: string;
  readonly timeoutMs?: number;
  readonly model?: string;
  readonly fallbackModel?: string;
  readonly fallbackState?: FallbackState;
}): Promise<{
  readonly outcome: ClusterOutcome;
  readonly killedKeys: readonly string[];
  readonly usage?: FixerUsage;
  readonly rateLimitExhausted?: boolean;
}> {
  const { targetRepoDir, runsDir, cluster, memoryStore, git, runner, tirion, backend, clock } =
    options;

  let verdict: TirionVerdict | undefined;
  let usage: FixerUsage | undefined;
  let rateLimitExhausted = false;

  if (options.offlinePatchPath) {
    await git.applyPatch(targetRepoDir, options.offlinePatchPath);
    verdict = { status: "killed", summary: "Applied recorded offline-drill patch fixture" };
  } else {
    const tmpDir = join(targetRepoDir, PROMPT_DIR_REL);
    mkdirSync(tmpDir, { recursive: true });
    const promptRel = `${PROMPT_DIR_REL}/prompt-${cluster.batchHash}.md`;
    const verdictRel = `${PROMPT_DIR_REL}/verdict-${cluster.batchHash}.json`;
    const targetTestFile = determineTargetTestFile(cluster, targetRepoDir);
    const promptText = buildTirionPrompt(cluster, verdictRel, targetRepoDir);
    writeFileSync(join(targetRepoDir, promptRel), promptText, "utf8");

    const envTimeout = Number(process.env.TIRION_TIMEOUT_MS);
    const defaultTimeoutMs = Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : 300_000;
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const fallbackModel = options.fallbackModel ?? (process.env.TIRION_FALLBACK_MODEL || undefined);
    const state = options.fallbackState;
    const activeModel =
      state && state.activeModel && clock.now().getTime() < state.stickyUntilMs
        ? state.activeModel
        : options.model;

    const invokeFixer = async (modelOverride?: string) => {
      if (backend) {
        return backend.run({
          cwd: targetRepoDir,
          targetFile: cluster.file,
          targetTestFile,
          prompt: promptText,
          promptFileRelative: promptRel,
          verdictFileRelative: verdictRel,
          timeoutMs,
          model: modelOverride,
        });
      }
      if (!tirion) {
        throw new Error("Either backend or tirion must be provided to processCluster");
      }
      return tirion.run({
        cwd: targetRepoDir,
        promptFileRelative: promptRel,
        timeoutMs,
        model: modelOverride,
      });
    };

    let cmdResult: {
      readonly exitCode: number;
      readonly stdout: string;
      readonly stderr: string;
      readonly timedOut?: boolean;
      readonly verdict?: TirionVerdict;
      readonly usage?: FixerUsage;
    };
    try {
      cmdResult = await withRateLimitBackoff(
        async () => {
          const res = await invokeFixer(activeModel);
          if (res.exitCode !== 0 && isRateLimitOutput(res.stdout, res.stderr)) {
            throw new Error(`HTTP 429 rate limit: ${(res.stderr || res.stdout).slice(0, 300)}`);
          }
          return res;
        },
        runsDir,
        clock,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (fallbackModel && activeModel !== fallbackModel) {
        const isDaily = DAILY_LIMIT_RE.test(msg);
        const stickyUntilMs = isDaily
          ? Number.MAX_SAFE_INTEGER
          : clock.now().getTime() + 30 * 60_000;
        if (state) {
          state.activeModel = fallbackModel;
          state.stickyUntilMs = stickyUntilMs;
        }
        appendLedgerEvent(runsDir, {
          type: "provider_fallback",
          data: {
            file: cluster.file,
            batchHash: cluster.batchHash,
            fromModel: activeModel ?? "primary",
            toModel: fallbackModel,
            reason: msg,
            stickyMode: isDaily ? "shift" : "30m",
          },
        });
        cmdResult = await invokeFixer(fallbackModel);
        if (cmdResult.exitCode !== 0 && isRateLimitOutput(cmdResult.stdout, cmdResult.stderr)) {
          rateLimitExhausted = true;
        }
      } else {
        rateLimitExhausted = isRateLimitOutput("", msg);
        cmdResult = { exitCode: 1, stdout: "", stderr: msg, timedOut: false };
      }
    }

    usage = cmdResult.usage;
    if (usage) {
      recordSpendEvent(runsDir, {
        provider: usage.backend,
        model: usage.model ?? activeModel ?? "unknown",
        usd: usage.estimatedCostUsd,
        stage: "fixer",
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimatedCostUsd: usage.estimatedCostUsd,
        backend: usage.backend,
      });
    }

    verdict = cmdResult.verdict ?? parseTirionVerdict(join(targetRepoDir, verdictRel), cmdResult.stdout);
    cleanupTempDir(targetRepoDir);

    if (cmdResult.timedOut || cmdResult.exitCode !== 0 || !verdict) {
      await git.resetHardClean(targetRepoDir, ["reports/", "stryker.config.json"]);
      appendLedgerEvent(runsDir, {
        type: "cluster_outcome",
        data: {
          file: cluster.file,
          batchHash: cluster.batchHash,
          outcome: "INFRA_ERROR",
          exitCode: cmdResult.exitCode,
          timedOut: cmdResult.timedOut ?? false,
        },
      });
      return { outcome: "INFRA_ERROR", killedKeys: [], usage, rateLimitExhausted };
    }
  }

  if (verdict.status === "suspected_bug") {
    await git.resetHardClean(targetRepoDir, ["reports/", "stryker.config.json"]);
    await recordResolvedCluster(memoryStore, cluster.batchHash, cluster.file, "SUSPECTED_BUG");
    appendLedgerEvent(runsDir, {
      type: "cluster_outcome",
      data: {
        file: cluster.file,
        batchHash: cluster.batchHash,
        outcome: "SUSPECTED_BUG",
        summary: verdict.summary,
        bugLocation: verdict.bugLocation,
      },
    });
    return { outcome: "SUSPECTED_BUG", killedKeys: [], usage };
  }

  if (verdict.status === "gave_up") {
    await git.resetHardClean(targetRepoDir, ["reports/", "stryker.config.json"]);
    for (const m of cluster.mutants) {
      await recordSuspectedEquivalent(memoryStore, m.key, cluster.file, verdict.summary);
    }
    await recordResolvedCluster(
      memoryStore,
      cluster.batchHash,
      cluster.file,
      "SUSPECTED_EQUIVALENT",
    );
    appendLedgerEvent(runsDir, {
      type: "cluster_outcome",
      data: {
        file: cluster.file,
        batchHash: cluster.batchHash,
        outcome: "SUSPECTED_EQUIVALENT",
        mutantKeys: cluster.mutants.map((m) => m.key),
        summary: verdict.summary,
      },
    });
    return { outcome: "SUSPECTED_EQUIVALENT", killedKeys: [], usage };
  }

  const guardResult = await runDiffGuardAndProof({
    targetRepoDir,
    runsDir,
    targetFile: cluster.file,
    targetMutants: cluster.mutants,
    git,
    runner,
  });

  if (!guardResult.ok) {
    await git.resetHardClean(targetRepoDir, ["reports/", "stryker.config.json"]);
    if (guardResult.reason === "empty diff") {
      appendLedgerEvent(runsDir, {
        type: "cluster_outcome",
        data: {
          file: cluster.file,
          batchHash: cluster.batchHash,
          outcome: "INFRA_ERROR",
          reason: guardResult.reason,
        },
      });
      return { outcome: "INFRA_ERROR", killedKeys: [], usage };
    }
    const isFailedProof = guardResult.reason?.includes("Stryker proof") ?? false;
    if (isFailedProof) {
      for (const m of cluster.mutants) {
        await recordSuspectedEquivalent(
          memoryStore,
          m.key,
          cluster.file,
          guardResult.reason ?? "failed kill proof",
        );
      }
    }
    const outcome: ClusterOutcome = isFailedProof ? "SUSPECTED_EQUIVALENT" : "GUARD_REJECTED";
    appendLedgerEvent(runsDir, {
      type: isFailedProof ? "cluster_outcome" : "guard_rejected",
      data: {
        file: cluster.file,
        batchHash: cluster.batchHash,
        outcome,
        reason: guardResult.reason,
      },
    });
    return { outcome, killedKeys: [], usage };
  }

  await git.stageFiles(targetRepoDir, guardResult.changedTestFiles);
  await git.commit(
    targetRepoDir,
    `test(mutant-shift): kill ${guardResult.killedKeys.length} mutant(s) in ${cluster.file}`,
  );
  await recordResolvedCluster(memoryStore, cluster.batchHash, cluster.file, "KILLED");

  appendLedgerEvent(runsDir, {
    type: "cluster_outcome",
    data: {
      file: cluster.file,
      batchHash: cluster.batchHash,
      outcome: "KILLED",
      killedKeys: guardResult.killedKeys,
      testFiles: guardResult.changedTestFiles,
    },
  });

  return { outcome: "KILLED", killedKeys: guardResult.killedKeys, usage };
}
