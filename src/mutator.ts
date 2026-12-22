import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSanitizedChildEnv, detectTargetRunner } from "./adapters.js";
import { appendLedgerEvent } from "./ledger.js";
import { registerActivePid, unregisterActivePid } from "./reconciler.js";
import {
  PRIORITY_MUTATORS,
  type MutantLane,
  type MutantRecord,
  type MutationParseResult,
  type ProcessRunner,
} from "./types.js";

interface RawStrykerLocation {
  readonly start?: { readonly line?: number; readonly column?: number };
  readonly end?: { readonly line?: number; readonly column?: number };
}

interface RawStrykerMutant {
  readonly mutatorName?: string;
  readonly replacement?: string;
  readonly status?: string;
  readonly location?: RawStrykerLocation;
}

interface RawStrykerReport {
  readonly files?: Record<string, { readonly mutants?: readonly RawStrykerMutant[] }>;
}

export function fileSlug(file: string): string {
  return file
    .replace(/^src\//, "")
    .replace(/\.ts$/, "")
    .replaceAll(/[^a-zA-Z0-9]+/g, "-")
    .toLowerCase();
}

export function computeMutantKey(input: {
  readonly file: string;
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
  readonly mutatorName: string;
  readonly replacement: string;
}): string {
  const payload = [
    input.file,
    input.startLine,
    input.startCol,
    input.endLine,
    input.endCol,
    input.mutatorName,
    input.replacement,
  ].join(":");
  return createHash("sha256").update(payload).digest("hex");
}

function classifyLane(status: string, mutatorName: string): MutantLane | undefined {
  if (status === "NoCoverage") return "tier3_nocoverage";
  if (status === "Survived") {
    return PRIORITY_MUTATORS.has(mutatorName) ? "tier1_priority" : "tier2_other_survived";
  }
  return undefined;
}

export function parseMutationReport(reportJson: unknown, targetFile: string): MutationParseResult {
  const parsed = reportJson as RawStrykerReport;
  const entry = parsed.files?.[targetFile];
  const rawMutants = entry?.mutants ?? [];

  let killed = 0;
  let timeout = 0;
  let noCoverage = 0;
  const survived: MutantRecord[] = [];
  const noCoverageMutants: MutantRecord[] = [];

  for (const raw of rawMutants) {
    const status = raw.status ?? "";
    const mutatorName = raw.mutatorName ?? "Unknown";
    if (status === "Killed") killed += 1;
    else if (status === "Timeout") timeout += 1;
    else if (status === "NoCoverage") noCoverage += 1;

    const lane = classifyLane(status, mutatorName);
    if (!lane) continue;

    const startLine = raw.location?.start?.line ?? 0;
    const startCol = raw.location?.start?.column ?? 0;
    const endLine = raw.location?.end?.line ?? 0;
    const endCol = raw.location?.end?.column ?? 0;
    const replacement = raw.replacement ?? "";

    const record: MutantRecord = {
      key: computeMutantKey({
        file: targetFile,
        startLine,
        startCol,
        endLine,
        endCol,
        mutatorName,
        replacement,
      }),
      file: targetFile,
      startLine,
      startCol,
      endLine,
      endCol,
      mutatorName,
      replacement,
      status,
      lane,
    };

    if (lane === "tier3_nocoverage") {
      noCoverageMutants.push(record);
    } else {
      survived.push(record);
    }
  }

  survived.sort((a, b) => {
    if (a.lane !== b.lane) return a.lane === "tier1_priority" ? -1 : 1;
    return a.startLine - b.startLine || a.startCol - b.startCol;
  });

  const totalMutants = rawMutants.length;
  const mutationScore =
    totalMutants === 0 ? 100 : Number((((killed + timeout) / totalMutants) * 100).toFixed(2));

  return {
    file: targetFile,
    totalMutants,
    killed,
    timeout,
    noCoverage,
    survived,
    noCoverageMutants,
    mutationScore,
  };
}

const STRYKER_CONFIG_FILES = [
  "stryker.config.json",
  "stryker.config.js",
  "stryker.config.mjs",
  "stryker.config.cjs",
] as const;

export function findStrykerConfig(targetRepoDir: string): string | undefined {
  for (const filename of STRYKER_CONFIG_FILES) {
    if (existsSync(join(targetRepoDir, filename))) {
      return filename;
    }
  }
  return undefined;
}

export interface RunStrykerOptions {
  readonly incremental?: boolean;
}

export async function runStrykerForFile(
  targetRepoDir: string,
  runsDir: string,
  targetFile: string,
  runner: ProcessRunner,
  timeoutMs = 300_000,
  options?: RunStrykerOptions,
): Promise<MutationParseResult> {
  const reportPath = join(targetRepoDir, "reports", "mutation", "mutation.json");
  if (existsSync(reportPath)) {
    rmSync(reportPath, { force: true });
  }

  const incrementalArgs: string[] = [];
  if (options?.incremental === true) {
    const cacheDir = join(targetRepoDir, ".mutant-shift", "cache");
    mkdirSync(cacheDir, { recursive: true });
    incrementalArgs.push("--incremental", "--incrementalFile", `.mutant-shift/cache/${fileSlug(targetFile)}.json`);
  } else if (options?.incremental === undefined) {
    const incrementalDir = join(targetRepoDir, "reports", "incremental");
    mkdirSync(incrementalDir, { recursive: true });
    incrementalArgs.push("--incremental", "--incrementalFile", `reports/incremental/${fileSlug(targetFile)}.json`);
  }

  const existingConfig = findStrykerConfig(targetRepoDir);
  let ephemeralConfigPath: string | undefined;
  const configArgs: string[] = [];
  if (!existingConfig) {
    const tmpDir = join(targetRepoDir, ".mutant-shift", "tmp");
    mkdirSync(tmpDir, { recursive: true });
    ephemeralConfigPath = join(tmpDir, "stryker.config.json");
    writeFileSync(
      ephemeralConfigPath,
      `${JSON.stringify(
        {
          testRunner: "vitest",
          coverageAnalysis: "perTest",
          reporters: ["json"],
          jsonReporter: { fileName: "reports/mutation/mutation.json" },
          tempDirName: ".stryker-tmp",
          cleanTempDir: "always",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    configArgs.push(".mutant-shift/tmp/stryker.config.json");
  }

  const pkgRunner = detectTargetRunner(targetRepoDir);
  const args = [
    ...pkgRunner.prefixArgs,
    "stryker",
    "run",
    ...configArgs,
    "--mutate",
    targetFile,
    "--reporters",
    "json",
    ...incrementalArgs,
  ];

  let spawnedPid: number | undefined;
  let result;
  try {
    result = await runner.run(pkgRunner.command, args, {
      cwd: targetRepoDir,
      env: buildSanitizedChildEnv(),
      timeoutMs,
      detached: true,
      onSpawn(pid) {
        spawnedPid = pid;
        registerActivePid(runsDir, pid, `stryker:${targetFile}`);
      },
    });
  } finally {
    if (spawnedPid !== undefined) {
      unregisterActivePid(runsDir, spawnedPid);
    }
    if (ephemeralConfigPath) {
      rmSync(ephemeralConfigPath, { force: true });
    }
  }

  if (result.timedOut) {
    throw new Error(`Stryker timed out on ${targetFile} after ${timeoutMs}ms`);
  }
  if (!existsSync(reportPath)) {
    throw new Error(
      `Stryker produced no mutation.json for ${targetFile} (exit=${result.exitCode}): ${result.stderr}`,
    );
  }

  const rawJson = JSON.parse(readFileSync(reportPath, "utf8")) as unknown;
  const parsed = parseMutationReport(rawJson, targetFile);

  appendLedgerEvent(runsDir, {
    type: "stryker_baseline",
    data: {
      file: targetFile,
      totalMutants: parsed.totalMutants,
      killed: parsed.killed,
      timeout: parsed.timeout,
      survivedCount: parsed.survived.length,
      noCoverage: parsed.noCoverage,
      mutationScore: parsed.mutationScore,
    },
  });

  return parsed;
}
