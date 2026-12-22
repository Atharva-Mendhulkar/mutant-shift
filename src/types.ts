export type PriorityMutatorName =
  | "ConditionalExpression"
  | "EqualityOperator"
  | "LogicalOperator"
  | "ArithmeticOperator";

export const PRIORITY_MUTATORS: ReadonlySet<string> = new Set<PriorityMutatorName>([
  "ConditionalExpression",
  "EqualityOperator",
  "LogicalOperator",
  "ArithmeticOperator",
]);

export type MutantLane = "tier1_priority" | "tier2_other_survived" | "tier3_nocoverage";

export interface MutantRecord {
  readonly key: string;
  readonly file: string;
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
  readonly mutatorName: string;
  readonly replacement: string;
  readonly status: string;
  readonly lane: MutantLane;
}

export interface MutationParseResult {
  readonly file: string;
  readonly totalMutants: number;
  readonly killed: number;
  readonly timeout: number;
  readonly noCoverage: number;
  readonly survived: readonly MutantRecord[];
  readonly noCoverageMutants: readonly MutantRecord[];
  readonly mutationScore: number;
}

export interface FileCoverageEntry {
  readonly file: string;
  readonly lineCoverage: number;
}

export interface MutantCluster {
  readonly file: string;
  readonly batchHash: string;
  readonly mutants: readonly MutantRecord[];
  readonly brief: string;
}

export type TirionVerdictStatus = "killed" | "suspected_bug" | "gave_up";

export interface TirionVerdict {
  readonly status: TirionVerdictStatus;
  readonly summary: string;
  readonly testFiles?: readonly string[];
  readonly bugLocation?: string;
}

export type ClusterOutcome =
  | "KILLED"
  | "SUSPECTED_EQUIVALENT"
  | "SUSPECTED_BUG"
  | "GUARD_REJECTED"
  | "INFRA_ERROR";

export interface GuardCheckResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly changedTestFiles: readonly string[];
}

export interface ActiveProcessEntry {
  readonly pid: number;
  readonly pgid: number;
  readonly startTime: string;
  readonly cmdline: string;
  readonly label: string;
}

export interface SpendEntry {
  readonly provider: string;
  readonly model: string;
  readonly usd: number;
  readonly stage: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly estimatedCostUsd?: number;
  readonly backend?: string;
}

export interface FixerUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
  readonly model?: string;
  readonly backend: "tirion" | "openai-compat";
}

export interface FixerRunRequest {
  readonly cwd: string;
  readonly targetFile: string;
  readonly targetTestFile: string;
  readonly prompt: string;
  readonly promptFileRelative?: string;
  readonly verdictFileRelative?: string;
  readonly timeoutMs: number;
  readonly model?: string;
}

export interface FixerRunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
  readonly verdict?: TirionVerdict;
  readonly usage?: FixerUsage;
}

export interface FixerBackend {
  readonly name: "tirion" | "openai-compat";
  run(request: FixerRunRequest): Promise<FixerRunResult>;
}

export interface LedgerEvent {
  readonly ts: string;
  readonly type:
    | "heartbeat"
    | "crash_reconciled"
    | "scout_completed"
    | "stryker_baseline"
    | "cluster_outcome"
    | "guard_rejected"
    | "pr_opened"
    | "pr_promoted"
    | "pr_gate_failed"
    | "spend"
    | "rate_limit_backoff"
    | "provider_fallback"
    | "triage_fallback"
    | "shift_completed";
  readonly data: Record<string, unknown>;
}

export interface CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
}

export interface ProcessRunner {
  run(
    command: string,
    args: readonly string[],
    options?: {
      readonly cwd?: string;
      readonly env?: Record<string, string | undefined>;
      readonly timeoutMs?: number;
      readonly detached?: boolean;
      readonly onSpawn?: (pid: number) => void;
    },
  ): Promise<CommandResult>;
}

export interface GitClient {
  headSha(cwd: string): Promise<string>;
  checkoutBranch(cwd: string, branch: string): Promise<void>;
  diffNameOnly(cwd: string): Promise<readonly string[]>;
  diffUnifiedZero(cwd: string): Promise<string>;
  stageFiles(cwd: string, files: readonly string[]): Promise<void>;
  commit(cwd: string, message: string): Promise<void>;
  pushForceWithLease(cwd: string, branch: string): Promise<void>;
  resetHardClean(cwd: string, excludes?: readonly string[]): Promise<void>;
  applyPatch(cwd: string, patchPath: string): Promise<void>;
}

export interface SonarClient {
  getFileLineCoverages(projectKey: string): Promise<readonly FileCoverageEntry[]>;
  getPrQualityGate(
    projectKey: string,
    prNumber: number,
  ): Promise<{ readonly status: string; readonly commitSha?: string }>;
}

export interface TirionRunner {
  run(options: {
    readonly cwd: string;
    readonly promptFileRelative: string;
    readonly timeoutMs: number;
    readonly model?: string;
  }): Promise<CommandResult>;
}

export interface Clock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}
