import { join, resolve } from "node:path";
import {
  FileWorkflowRunStore,
  createOmega,
  createWorkflowCheckpointer,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  workflowRunCheckpoint,
  type JsonValue,
} from "@future-agi/omega-core";
import { FileMemoryStore } from "@future-agi/omega-memory";
import {
  createGitClient,
  createOmegaTirionRunner,
  createProcessRunner,
  createSonarClient,
  systemClock,
} from "./adapters.js";
import { isClusterResolved, isSuspectedEquivalent, processCluster, type FallbackState } from "./fixer.js";
import { detectDefaultBranch, publishFilePr } from "./gatekeeper.js";
import { appendLedgerEvent, readLedgerEvents } from "./ledger.js";
import { fileSlug, runStrykerForFile } from "./mutator.js";
import { reconcileOnStartup } from "./reconciler.js";
import { generateMorningReport } from "./report.js";
import { runScout } from "./scout.js";
import { triageClusters } from "./triage.js";
import type {
  Clock,
  FileCoverageEntry,
  FixerBackend,
  GitClient,
  ProcessRunner,
  SonarClient,
  TirionRunner,
} from "./types.js";

export interface ShiftOptions {
  readonly mode: "live" | "offline-drill";
  readonly targetRepoDir: string;
  readonly runsDir: string;
  readonly maxFiles?: number;
  readonly targetFile?: string;
  readonly targetFiles?: readonly string[];
  readonly offlinePatchPath?: string;
  readonly shiftHours?: number;
  readonly clusterDelayMs?: number;
  readonly roundCooldownMs?: number;
  readonly openPr?: boolean;
  readonly gate?: "none" | "ci" | "sonar";
  readonly baseBranch?: string;
  readonly maxCostUsd?: number;
  readonly maxTokens?: number;
  readonly repeat?: boolean;
  readonly resume?: boolean;
  readonly model?: string;
  readonly fallbackModel?: string;
  readonly fixerTimeoutMs?: number;
  readonly deps?: {
    readonly runner?: ProcessRunner;
    readonly git?: GitClient;
    readonly tirion?: TirionRunner;
    readonly backend?: FixerBackend;
    readonly sonar?: SonarClient;
    readonly clock?: Clock;
  };
}

export async function runMutantShift(options: ShiftOptions): Promise<{
  readonly status: string;
  readonly mdPath: string;
  readonly htmlPath: string;
  readonly budgetExceeded?: boolean;
  readonly prGateFailed?: boolean;
}> {
  const targetRepoDir = resolve(options.targetRepoDir);
  const runsDir = resolve(options.runsDir);
  const runner = options.deps?.runner ?? createProcessRunner();
  const git = options.deps?.git ?? createGitClient(runner);
  const tirion = options.deps?.tirion ?? createOmegaTirionRunner();
  const backend = options.deps?.backend;
  const clock = options.deps?.clock ?? systemClock;
  const openPr = options.openPr ?? options.mode === "live";
  const gate = options.gate ?? "sonar";
  const repeat = options.repeat ?? true;
  const resume = options.resume ?? true;
  const memoryStore = new FileMemoryStore(join(runsDir, "omega-memory.json"));
  const runStore = new FileWorkflowRunStore(join(runsDir, "omega-runs.json"));
  const checkpointer = createWorkflowCheckpointer({ store: runStore, durability: "sync" });

  const sonarToken = process.env.SONAR_TOKEN ?? "";
  const sonarProjectKey = process.env.SONAR_PROJECT_KEY ?? "";
  const githubRepo = process.env.TARGET_GITHUB_REPO ?? "";
  const sonar = options.deps?.sonar ?? (sonarToken ? createSonarClient(sonarToken) : undefined);

  const scoutTool = tool({
    name: "scout_files",
    description: "Rank eligible src/*.ts files by SonarQube line coverage.",
    inputSchema: { type: "object", properties: {} },
    execute: async () => {
      const queue = await runScout(targetRepoDir, runsDir, sonarProjectKey, sonar);
      const filtered = options.targetFiles?.length
        ? queue.filter((q) => options.targetFiles!.includes(q.file))
        : options.targetFile
          ? queue.filter((q) => q.file === options.targetFile)
          : queue;
      const sliced = options.maxFiles ? filtered.slice(0, options.maxFiles) : filtered;
      return {
        queue: sliced.map((item) => ({ file: item.file, lineCoverage: item.lineCoverage })),
      };
    },
  });

  const processFilesTool = tool({
    name: "process_files",
    description: "Run Stryker, triage clusters, invoke Tirion/patch, guard, and open PRs.",
    inputSchema: { type: "object", properties: { queue: { type: "array" } } },
    execute: async (input: unknown) => {
      const raw = input as {
        readonly queue?: readonly FileCoverageEntry[];
        readonly content?: { readonly queue?: readonly FileCoverageEntry[] };
      };
      const queue = raw.queue ?? raw.content?.queue ?? [];
      const summaries: Array<{ [key: string]: JsonValue }> = [];
      const shiftStartMs = clock.now().getTime();
      const shiftEndMs =
        options.shiftHours !== undefined && options.shiftHours > 0
          ? shiftStartMs + options.shiftHours * 3_600_000
          : undefined;
      const clusterDelayMs = options.clusterDelayMs ?? (shiftEndMs !== undefined ? 30_000 : 0);
      const roundCooldownMs = options.roundCooldownMs ?? (shiftEndMs !== undefined ? 180_000 : 0);
      const fallbackState: FallbackState = { stickyUntilMs: 0 };
      let totalTokens = 0;
      let totalCostUsd = 0;
      let budgetExceeded = false;

      let round = 0;
      while (true) {
        round += 1;
        let roundKilledTotal = 0;
        let roundAttemptedClusters = 0;

        for (const item of queue) {
          if (shiftEndMs !== undefined && clock.now().getTime() >= shiftEndMs) break;
          if (budgetExceeded) break;

          appendLedgerEvent(runsDir, { type: "heartbeat", data: { stage: "file_start", file: item.file } });
          const branch = `mutant-shift/${fileSlug(item.file)}`;
          if (openPr) {
            await git.checkoutBranch(targetRepoDir, branch);
          }

          const baseline = await runStrykerForFile(targetRepoDir, runsDir, item.file, runner);
          const eligible: typeof baseline.survived[number][] = [];
          for (const m of baseline.survived) {
            if (!(await isSuspectedEquivalent(memoryStore, m.key))) {
              eligible.push(m);
            }
          }

          const clusters = await triageClusters({
            file: item.file,
            mutants: eligible,
            offlineDrill: options.mode === "offline-drill",
            model: options.model ?? process.env.OMEGA_MODEL,
            runsDir,
          });

          let killedTotal = 0;
          const targets = options.mode === "offline-drill" ? clusters.slice(0, 1) : clusters;
          for (const cluster of targets) {
            if (shiftEndMs !== undefined && clock.now().getTime() >= shiftEndMs) break;
            if (
              (options.maxCostUsd !== undefined && totalCostUsd >= options.maxCostUsd) ||
              (options.maxTokens !== undefined && totalTokens >= options.maxTokens)
            ) {
              budgetExceeded = true;
              break;
            }
            if (await isClusterResolved(memoryStore, cluster.batchHash)) {
              continue;
            }
            roundAttemptedClusters += 1;
            const res = await processCluster({
              targetRepoDir,
              runsDir,
              cluster,
              memoryStore,
              git,
              runner,
              tirion,
              backend,
              clock,
              offlinePatchPath: options.offlinePatchPath,
              timeoutMs: options.fixerTimeoutMs,
              model: options.model,
              fallbackModel: options.fallbackModel,
              fallbackState,
            });
            if (res.usage) {
              totalTokens += res.usage.inputTokens + res.usage.outputTokens;
              totalCostUsd += res.usage.estimatedCostUsd;
            }
            killedTotal += res.killedKeys.length;
            if (clusterDelayMs > 0) {
              await clock.sleep(clusterDelayMs);
            }
          }

          roundKilledTotal += killedTotal;
          if (openPr && options.mode === "live" && killedTotal > 0 && githubRepo) {
            const after = await runStrykerForFile(targetRepoDir, runsDir, item.file, runner);
            const baseBranch =
              options.baseBranch ?? (await detectDefaultBranch(runner, targetRepoDir));
            await publishFilePr({
              targetRepoDir,
              runsDir,
              file: item.file,
              branch,
              githubRepo,
              sonarProjectKey,
              baselineScore: baseline.mutationScore,
              afterScore: after.mutationScore,
              killedCount: killedTotal,
              git,
              runner,
              sonar,
              clock,
              gate,
              baseBranch,
            });
          }

          summaries.push({ file: item.file, killedTotal, baselineScore: baseline.mutationScore });
        }

        if (shiftEndMs === undefined || budgetExceeded) break;
        if (!repeat && roundAttemptedClusters === 0) break;

        const nowMs = clock.now().getTime();
        const elapsedMs = nowMs - shiftStartMs;
        const remainingMs = Math.max(0, shiftEndMs - nowMs);
        appendLedgerEvent(runsDir, {
          type: "heartbeat",
          data: {
            stage: "round_complete",
            round,
            elapsedMs,
            remainingMs,
            killedTotal: roundKilledTotal,
            activeModel:
              fallbackState.activeModel && nowMs < fallbackState.stickyUntilMs
                ? fallbackState.activeModel
                : process.env.TIRION_MODEL || "primary",
          },
        });

        if (remainingMs <= 0) break;
        if (roundCooldownMs > 0) {
          await clock.sleep(Math.min(roundCooldownMs, remainingMs));
        }
      }

      return summaries;
    },
  });

  const reportTool = tool({
    name: "generate_report",
    description: "Render Morning Report from runs/shift-log.jsonl.",
    inputSchema: { type: "object", properties: {} },
    execute: async () => generateMorningReport(runsDir),
  });

  const workflow = defineWorkflow({
    id: "mutant-shift-overnight",
    name: "Mutant Shift Overnight",
    steps: [
      inputStep("start"),
      toolStep("scout", scoutTool),
      toolStep("mutate_and_fix", processFilesTool, { inputFrom: "nodes.scout.content" }),
      toolStep("report", reportTool),
      outputStep("done"),
    ],
  });

  // Always reconcile orphaned child PGIDs, .stryker-tmp, and dirty git state before run or resume.
  await reconcileOnStartup(targetRepoDir, runsDir, git);

  const app = createOmega({ tools: [scoutTool, processFilesTool, reportTool] });
  const existingRuns = resume ? await runStore.list() : [];
  const resumable = resume
    ? existingRuns.find((r) => r.status === "failed" || r.status === "waiting")
    : undefined;

  const runOutput = resumable
    ? await app.resumeWorkflow(workflow, {}, {
        checkpoint: workflowRunCheckpoint(resumable, "latest"),
        previousSteps: resumable.run.steps,
        previousCheckpoints: resumable.run.checkpoints,
      })
    : await app.runWorkflow(workflow, {}, {
        checkpointer,
        threadId: "mutant-shift-main",
      });

  const reportPaths = generateMorningReport(runsDir);
  const events = readLedgerEvents(runsDir);
  const prGateFailed = events.some((e) => e.type === "pr_gate_failed");
  appendLedgerEvent(runsDir, {
    type: "shift_completed",
    data: { status: runOutput.status, ...reportPaths },
  });

  return { status: runOutput.status, ...reportPaths, prGateFailed };
}
