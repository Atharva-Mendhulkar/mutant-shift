#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FileMemoryStore } from "@future-agi/omega-memory";
import {
  OpenAiCompatFixerBackend,
  TirionFixerBackend,
  buildSanitizedChildEnv,
  createGitClient,
  createProcessRunner,
  systemClock,
} from "./adapters.js";
import { discoverRepo, getPackageManagerRunner } from "./discovery.js";
import { processCluster, type FallbackState } from "./fixer.js";
import { fileSlug, runStrykerForFile } from "./mutator.js";
import { generateMorningReport } from "./report.js";
import { deterministicClusters, triageClusters } from "./triage.js";
import type { Clock, FixerBackend, GitClient, ProcessRunner } from "./types.js";
import { runMutantShift } from "./workflow.js";

export const EXIT_CODES = {
  OK: 0,
  UNEXPECTED_ERROR: 1,
  CONFIG_OR_ENV_ERROR: 2,
  TARGET_TESTS_FAILING: 3,
  NO_MUTANTS_KILLED: 4,
  BUDGET_EXCEEDED: 5,
  PROVIDER_EXHAUSTED: 6,
  PR_GATE_FAILED: 7,
} as const;

export type Subcommand = "doctor" | "scan" | "fix" | "shift" | "report";

export interface ParsedCli {
  readonly subcommand?: Subcommand;
  readonly unknownCommand?: string;
  readonly cwd: string;
  readonly json: boolean;
  readonly verbose: boolean;
  readonly noColor: boolean;
  readonly version: boolean;
  readonly help: boolean;
  readonly skipTests: boolean;
  readonly dryRun: boolean;
  readonly incremental: boolean;
  readonly runsDir?: string;
  readonly targetDir?: string;
  readonly file?: string;
  readonly maxFiles?: number;
  readonly mode: "live" | "offline-drill";
  readonly offlinePatchPath?: string;
  readonly shiftHours?: number;
  readonly clusterDelayMs?: number;
  readonly roundCooldownMs?: number;
  readonly apply: boolean;
  readonly patchOut?: string;
  readonly backend: "auto" | "tirion" | "openai-compat";
  readonly model?: string;
  readonly fallbackModel?: string;
  readonly maxClusters: number;
  readonly maxCostUsd: number;
  readonly maxTokens: number;
  readonly fixerTimeoutMs: number;
  readonly allowDirty: boolean;
  readonly offlineDrill: boolean;
  readonly openPr: boolean;
  readonly gate: "none" | "ci" | "sonar";
  readonly baseBranch?: string;
  readonly repeat: boolean;
  readonly resume: boolean;
  readonly files?: readonly string[];
}

export interface CliDeps {
  readonly runner?: ProcessRunner;
  readonly git?: GitClient;
  readonly backend?: FixerBackend;
  readonly clock?: Clock;
  readonly hasTirionOnPath?: () => boolean;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
  readonly runShift?: typeof runMutantShift;
  readonly generateReport?: typeof generateMorningReport;
}

function getPackageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

function getPackageVersion(): string {
  try {
    const pkgPath = resolve(getPackageRoot(), "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function parseCliArgs(argv: readonly string[], baseCwd = process.cwd()): ParsedCli {
  let subcommand: Subcommand | undefined;
  let unknownCommand: string | undefined;
  let cwd = baseCwd;
  let json = false;
  let verbose = false;
  let noColor = false;
  let version = false;
  let help = false;
  let skipTests = false;
  let dryRun = false;
  let incremental = true;
  let runsDir: string | undefined;
  let targetDir: string | undefined;
  let file: string | undefined;
  let maxFiles: number | undefined;
  let mode: "live" | "offline-drill" = "live";
  let offlinePatchPath: string | undefined;
  let shiftHours: number | undefined;
  let clusterDelayMs: number | undefined;
  let roundCooldownMs: number | undefined;
  let apply = false;
  let patchOut: string | undefined;
  let backend: "auto" | "tirion" | "openai-compat" = "auto";
  let model: string | undefined;
  let fallbackModel: string | undefined;
  let maxClusters = 5;
  let maxCostUsd = 1.0;
  let maxTokens = 200_000;
  let fixerTimeoutMs = 300_000;
  let allowDirty = false;
  let offlineDrill = false;
  let openPr = false;
  let gate: "none" | "ci" | "sonar" = "sonar";
  let baseBranch: string | undefined;
  let repeat = false;
  let resume = true;
  let files: readonly string[] | undefined;

  const readVal = (i: number): string | undefined =>
    i + 1 < argv.length ? argv[i + 1] : undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--verbose") verbose = true;
    else if (arg === "--no-color") noColor = true;
    else if (arg === "--version" || arg === "-v") version = true;
    else if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--skip-tests") skipTests = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--no-incremental") incremental = false;
    else if (arg === "--apply") apply = true;
    else if (arg === "--allow-dirty") allowDirty = true;
    else if (arg === "--offline-drill") offlineDrill = true;
    else if (arg === "--open-pr") openPr = true;
    else if (arg === "--repeat") repeat = true;
    else if (arg === "--no-resume") resume = false;
    else if (arg === "--cwd") {
      const v = readVal(i);
      if (v) {
        cwd = resolve(baseCwd, v);
        i += 1;
      }
    } else if (arg === "--runs" || arg === "--runs-dir") {
      const v = readVal(i);
      if (v) {
        runsDir = v;
        i += 1;
      }
    } else if (arg === "--target") {
      const v = readVal(i);
      if (v) {
        targetDir = v;
        i += 1;
      }
    } else if (arg === "--file") {
      const v = readVal(i);
      if (v) {
        file = v;
        i += 1;
      }
    } else if (arg === "--max-files") {
      const v = readVal(i);
      if (v) {
        maxFiles = Number.parseInt(v, 10);
        i += 1;
      }
    } else if (arg === "--mode") {
      const v = readVal(i);
      if (v === "offline-drill" || v === "live") {
        mode = v;
        i += 1;
      }
    } else if (arg === "--offline-patch") {
      const v = readVal(i);
      if (v) {
        offlinePatchPath = v;
        i += 1;
      }
    } else if (arg === "--shift-hours" || arg === "--hours") {
      const v = readVal(i);
      if (v) {
        shiftHours = Number.parseFloat(v);
        i += 1;
      }
    } else if (arg === "--cluster-delay-ms") {
      const v = readVal(i);
      if (v) {
        clusterDelayMs = Number.parseInt(v, 10);
        i += 1;
      }
    } else if (arg === "--round-cooldown-ms") {
      const v = readVal(i);
      if (v) {
        roundCooldownMs = Number.parseInt(v, 10);
        i += 1;
      }
    } else if (arg === "--patch-out") {
      const v = readVal(i);
      if (v) {
        patchOut = v;
        i += 1;
      }
    } else if (arg === "--backend") {
      const v = readVal(i);
      if (v === "auto" || v === "tirion" || v === "openai-compat") {
        backend = v;
        i += 1;
      }
    } else if (arg === "--model") {
      const v = readVal(i);
      if (v) {
        model = v;
        i += 1;
      }
    } else if (arg === "--fallback-model") {
      const v = readVal(i);
      if (v) {
        fallbackModel = v;
        i += 1;
      }
    } else if (arg === "--max-clusters") {
      const v = readVal(i);
      if (v) {
        maxClusters = Number.parseInt(v, 10);
        i += 1;
      }
    } else if (arg === "--max-cost-usd") {
      const v = readVal(i);
      if (v) {
        maxCostUsd = Number.parseFloat(v);
        i += 1;
      }
    } else if (arg === "--max-tokens") {
      const v = readVal(i);
      if (v) {
        maxTokens = Number.parseInt(v, 10);
        i += 1;
      }
    } else if (arg === "--fixer-timeout-ms") {
      const v = readVal(i);
      if (v) {
        fixerTimeoutMs = Number.parseInt(v, 10);
        i += 1;
      }
    } else if (arg === "--gate") {
      const v = readVal(i);
      if (v === "none" || v === "ci" || v === "sonar") {
        gate = v;
        i += 1;
      }
    } else if (arg === "--base-branch") {
      const v = readVal(i);
      if (v) {
        baseBranch = v;
        i += 1;
      }
    } else if (arg === "--files") {
      const v = readVal(i);
      if (v) {
        files = v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        i += 1;
      }
    } else if (!arg.startsWith("-")) {
      if (!subcommand && !unknownCommand) {
        if (
          arg === "doctor" ||
          arg === "scan" ||
          arg === "fix" ||
          arg === "shift" ||
          arg === "report"
        ) {
          subcommand = arg;
        } else {
          unknownCommand = arg;
        }
      } else if ((subcommand === "scan" || subcommand === "fix") && !file) {
        file = arg;
      }
    }
  }

  return {
    subcommand,
    unknownCommand,
    cwd,
    json,
    verbose,
    noColor,
    version,
    help,
    skipTests,
    dryRun,
    incremental,
    runsDir,
    targetDir,
    file,
    maxFiles,
    mode,
    offlinePatchPath,
    shiftHours,
    clusterDelayMs,
    roundCooldownMs,
    apply,
    patchOut,
    backend,
    model,
    fallbackModel,
    maxClusters,
    maxCostUsd,
    maxTokens,
    fixerTimeoutMs,
    allowDirty,
    offlineDrill,
    openPr,
    gate,
    baseBranch,
    repeat,
    resume,
    files,
  };
}

const CLI_BANNER = [
  "███    ███ ██    ██ ████████  █████  ███    ██ ████████   ▀▄ ▄▀   ███████ ██   ██ ██ ███████ ████████",
  "████  ████ ██    ██    ██    ██   ██ ████   ██    ██       ▀█▀    ██      ██   ██ ██ ██         ██   ",
  "██ ████ ██ ██    ██    ██    ███████ ██ ██  ██    ██      ▄▀·▀▄   ███████ ███████ ██ █████      ██   ",
  "██  ██  ██ ██    ██    ██    ██   ██ ██  ██ ██    ██       ▄█▄         ██ ██   ██ ██ ██         ██   ",
  "██      ██  ██████     ██    ██   ██ ██   ████    ██      ▄▀ ▀▄   ███████ ██   ██ ██ ██         ██   ",
].join("\n");

function formatHelp(): string {
  return [
    CLI_BANNER,
    "",
    "mutant-shift — Overnight mutation testing & test generation CLI",
    "",
    "Usage: mutant-shift <command> [options]   (or mutant <command> [options])",
    "",
    "Commands:",
    "  doctor    Verify environment, Vitest config, and baseline test suite",
    "  scan      Discover source files and run deterministic StrykerJS mutation scan (LLM-free)",
    "  fix       Kill surviving mutants in a target file and emit a verified patch",
    "  shift     Run full overnight mutation-killing workflow",
    "  report    Generate Morning Report (Markdown + HTML) from shift ledger",
    "",
    "Global Options:",
    "  --cwd <dir>       Working directory of target repository (default: cwd)",
    "  --json            Emit machine-readable JSON output (schemaVersion: 1.0)",
    "  --verbose         Show detailed output",
    "  --no-color        Disable ANSI colors",
    "  -v, --version     Print version",
    "  -h, --help        Print help",
    "",
    "Exit Codes:",
    "  0  OK",
    "  1  UNEXPECTED_ERROR",
    "  2  CONFIG_OR_ENV_ERROR",
    "  3  TARGET_TESTS_FAILING",
    "  4  NO_MUTANTS_KILLED",
    "  5  BUDGET_EXCEEDED",
    "  6  PROVIDER_EXHAUSTED",
  ].join("\n");
}

function isTirionAvailable(): boolean {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(process.platform === "win32" ? ";" : ":")) {
    if (!dir) continue;
    if (existsSync(join(dir, "tirion"))) return true;
  }
  return false;
}

function selectFixerBackend(
  requested: "auto" | "tirion" | "openai-compat",
  model: string | undefined,
  deps: CliDeps,
): FixerBackend {
  if (deps.backend) return deps.backend;
  const tirionPresent = (deps.hasTirionOnPath ?? isTirionAvailable)();
  if (requested === "tirion" || (requested === "auto" && tirionPresent)) {
    return new TirionFixerBackend();
  }
  return new OpenAiCompatFixerBackend({ model });
}

function isNodeVersionSupported(versionStr: string): boolean {
  const [major = 0, minor = 0] = versionStr.split(".").map((n) => Number.parseInt(n, 10));
  return major > 22 || (major === 22 && minor >= 18);
}

export async function runCli(argv: readonly string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.stdout ?? ((t: string) => process.stdout.write(`${t}\n`));
  const errOut = deps.stderr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const runner = deps.runner ?? createProcessRunner();
  const parsed = parseCliArgs(argv);

  if (parsed.version) {
    const version = getPackageVersion();
    out(parsed.json ? JSON.stringify({ schemaVersion: "1.0", version }) : version);
    return EXIT_CODES.OK;
  }

  if (parsed.help || (!parsed.subcommand && !parsed.unknownCommand)) {
    out(formatHelp());
    return EXIT_CODES.OK;
  }

  if (parsed.unknownCommand) {
    const msg = `Unknown command: ${parsed.unknownCommand}`;
    if (parsed.json) {
      out(JSON.stringify({ schemaVersion: "1.0", ok: false, error: msg }));
    } else {
      errOut(`${msg}\n\n${formatHelp()}`);
    }
    return EXIT_CODES.CONFIG_OR_ENV_ERROR;
  }

  if (!existsSync(parsed.cwd)) {
    const msg = `Target directory does not exist: ${parsed.cwd}`;
    if (parsed.json) {
      out(JSON.stringify({ schemaVersion: "1.0", command: parsed.subcommand, ok: false, error: msg }));
    } else {
      errOut(msg);
    }
    return EXIT_CODES.CONFIG_OR_ENV_ERROR;
  }

  try {
    if (parsed.subcommand === "doctor") {
      const discovery = discoverRepo(parsed.cwd);
      const nodeOk = isNodeVersionSupported(process.versions.node);
      const vitestOk = discovery.hasVitest;

      const checks: Array<{ name: string; ok: boolean; detail: string }> = [
        { name: "node", ok: nodeOk, detail: `v${process.versions.node}` },
        {
          name: "package_manager",
          ok: true,
          detail: discovery.packageManager,
        },
        {
          name: "vitest_config",
          ok: vitestOk,
          detail:
            discovery.vitestConfig ??
            (vitestOk ? "zero-config (package.json vitest)" : "missing vitest.config.*, vite.config.* with test, or vitest dependency"),
        },
        {
          name: "source_files",
          ok: discovery.sourceFiles.length > 0,
          detail: `${discovery.sourceFiles.length} file(s)`,
        },
      ];

      let testsOk = true;
      if (vitestOk && !parsed.skipTests) {
        const pmRunner = getPackageManagerRunner(discovery.packageManager);
        const testRes = await runner.run(pmRunner.command, [...pmRunner.prefixArgs, "vitest", "run"], {
          cwd: parsed.cwd,
          env: buildSanitizedChildEnv(),
          timeoutMs: 120_000,
        });
        testsOk = testRes.exitCode === 0 && !testRes.timedOut;
        checks.push({
          name: "target_tests",
          ok: testsOk,
          detail: testsOk ? "passed" : `failed (exit=${testRes.exitCode})`,
        });
      }

      const ok = nodeOk && vitestOk && testsOk;
      const exitCode = !vitestOk || !nodeOk
        ? EXIT_CODES.CONFIG_OR_ENV_ERROR
        : !testsOk
          ? EXIT_CODES.TARGET_TESTS_FAILING
          : EXIT_CODES.OK;

      if (parsed.json) {
        out(
          JSON.stringify(
            {
              schemaVersion: "1.0",
              command: "doctor",
              ok,
              cwd: parsed.cwd,
              packageManager: discovery.packageManager,
              vitestConfig: discovery.vitestConfig ?? null,
              strykerConfig: discovery.strykerConfig ?? null,
              isMonorepo: discovery.isMonorepo,
              workspaces: discovery.workspaces,
              sourceFilesCount: discovery.sourceFiles.length,
              checks,
            },
            null,
            2,
          ),
        );
      } else {
        out(`doctor: ${ok ? "OK" : "FAILED"} (${parsed.cwd})`);
        for (const c of checks) {
          out(`  [${c.ok ? "PASS" : "FAIL"}] ${c.name}: ${c.detail}`);
        }
      }
      return exitCode;
    }

    if (parsed.subcommand === "scan") {
      const discovery = discoverRepo(parsed.cwd);
      if (!discovery.hasVitest) {
        const msg = "No Vitest config or vitest dependency found.";
        if (parsed.json) {
          out(JSON.stringify({ schemaVersion: "1.0", command: "scan", ok: false, error: msg }));
        } else {
          errOut(msg);
        }
        return EXIT_CODES.CONFIG_OR_ENV_ERROR;
      }

      let targetFiles: readonly string[];
      if (parsed.file) {
        if (!existsSync(join(parsed.cwd, parsed.file))) {
          const msg = `Target file not found: ${parsed.file}`;
          if (parsed.json) {
            out(JSON.stringify({ schemaVersion: "1.0", command: "scan", ok: false, error: msg }));
          } else {
            errOut(msg);
          }
          return EXIT_CODES.CONFIG_OR_ENV_ERROR;
        }
        targetFiles = [parsed.file];
      } else {
        targetFiles =
          parsed.maxFiles !== undefined && parsed.maxFiles >= 0
            ? discovery.sourceFiles.slice(0, parsed.maxFiles)
            : discovery.sourceFiles;
      }

      const runsDir = resolve(parsed.cwd, parsed.runsDir ?? join(".mutant-shift", "runs"));
      mkdirSync(runsDir, { recursive: true });

      const results = [];
      if (!parsed.dryRun) {
        for (const file of targetFiles) {
          const mutation = await runStrykerForFile(parsed.cwd, runsDir, file, runner, undefined, {
            incremental: parsed.incremental,
          });
          const clusters = deterministicClusters(file, mutation.survived);
          results.push({
            file,
            totalMutants: mutation.totalMutants,
            killed: mutation.killed,
            timeout: mutation.timeout,
            noCoverage: mutation.noCoverage,
            survivedCount: mutation.survived.length,
            mutationScore: mutation.mutationScore,
            clusters,
          });
        }
      }

      if (parsed.json) {
        out(
          JSON.stringify(
            {
              schemaVersion: "1.0",
              command: "scan",
              ok: true,
              cwd: parsed.cwd,
              packageManager: discovery.packageManager,
              dryRun: parsed.dryRun,
              filesDiscovered: discovery.sourceFiles.length,
              filesScanned: results.length,
              discoveredFiles: parsed.dryRun ? targetFiles : undefined,
              results,
            },
            null,
            2,
          ),
        );
      } else {
        out(`scan: ${results.length} file(s) scanned in ${parsed.cwd}`);
        for (const r of results) {
          out(`  ${r.file}: ${r.mutationScore}% (${r.killed}/${r.totalMutants} killed, ${r.survivedCount} survived, ${r.clusters.length} cluster(s))`);
        }
      }
      return EXIT_CODES.OK;
    }

    if (parsed.subcommand === "fix") {
      if (!parsed.file) {
        const msg = "fix requires a target file: mutant-shift fix <file>";
        if (parsed.json) {
          out(JSON.stringify({ schemaVersion: "1.0", command: "fix", ok: false, error: msg }));
        } else {
          errOut(msg);
        }
        return EXIT_CODES.CONFIG_OR_ENV_ERROR;
      }

      const discovery = discoverRepo(parsed.cwd);
      if (!discovery.hasVitest) {
        const msg = "No Vitest config or vitest dependency found.";
        if (parsed.json) {
          out(JSON.stringify({ schemaVersion: "1.0", command: "fix", ok: false, error: msg }));
        } else {
          errOut(msg);
        }
        return EXIT_CODES.CONFIG_OR_ENV_ERROR;
      }

      if (!existsSync(join(parsed.cwd, parsed.file))) {
        const msg = `Target file not found: ${parsed.file}`;
        if (parsed.json) {
          out(JSON.stringify({ schemaVersion: "1.0", command: "fix", ok: false, error: msg }));
        } else {
          errOut(msg);
        }
        return EXIT_CODES.CONFIG_OR_ENV_ERROR;
      }

      if (!parsed.allowDirty) {
        const statusRes = await runner.run("git", ["status", "--porcelain"], { cwd: parsed.cwd });
        if (statusRes.exitCode !== 0) {
          const msg = `git status failed: ${statusRes.stderr.trim()}`;
          if (parsed.json) {
            out(JSON.stringify({ schemaVersion: "1.0", command: "fix", ok: false, error: msg }));
          } else {
            errOut(msg);
          }
          return EXIT_CODES.CONFIG_OR_ENV_ERROR;
        }
        const dirtyLines = statusRes.stdout
          .split("\n")
          .map((l) => l.trimEnd())
          .filter((l) => l.length > 0 && !l.endsWith(".mutant-shift/") && !l.includes(" .mutant-shift/"));
        if (dirtyLines.length > 0) {
          const msg = "Working tree is dirty. Commit/stash changes or pass --allow-dirty.";
          if (parsed.json) {
            out(JSON.stringify({ schemaVersion: "1.0", command: "fix", ok: false, error: msg }));
          } else {
            errOut(msg);
          }
          return EXIT_CODES.CONFIG_OR_ENV_ERROR;
        }
      }

      const pmRunner = getPackageManagerRunner(discovery.packageManager);
      const baseTestRes = await runner.run(pmRunner.command, [...pmRunner.prefixArgs, "vitest", "run"], {
        cwd: parsed.cwd,
        env: buildSanitizedChildEnv(),
        timeoutMs: 120_000,
      });
      if (baseTestRes.exitCode !== 0 || baseTestRes.timedOut) {
        const msg = `Baseline test suite failed (exit=${baseTestRes.exitCode})`;
        if (parsed.json) {
          out(JSON.stringify({ schemaVersion: "1.0", command: "fix", ok: false, error: msg }));
        } else {
          errOut(msg);
        }
        return EXIT_CODES.TARGET_TESTS_FAILING;
      }

      const runsDir = resolve(parsed.cwd, parsed.runsDir ?? join(".mutant-shift", "runs"));
      mkdirSync(runsDir, { recursive: true });
      const git = deps.git ?? createGitClient(runner);
      const clock = deps.clock ?? systemClock;
      const memoryStore = new FileMemoryStore(join(runsDir, "omega-memory.json"));
      const backend = selectFixerBackend(parsed.backend, parsed.model, deps);
      const baseSha = await git.headSha(parsed.cwd);

      const baseline = await runStrykerForFile(parsed.cwd, runsDir, parsed.file, runner, undefined, {
        incremental: parsed.incremental,
      });

      const allClusters = await triageClusters({
        file: parsed.file,
        mutants: baseline.survived,
        offlineDrill: parsed.offlineDrill,
        model: parsed.offlineDrill ? undefined : parsed.model,
        runsDir,
      });
      const clusters = allClusters.slice(0, Math.max(0, parsed.maxClusters));

      const defaultPatchRel = join(".mutant-shift", "patches", `${fileSlug(parsed.file)}.patch`);
      const patchPath = resolve(parsed.cwd, parsed.patchOut ?? defaultPatchRel);
      const offlinePatchPath = parsed.offlineDrill
        ? parsed.offlinePatchPath
          ? resolve(parsed.cwd, parsed.offlinePatchPath)
          : resolve(getPackageRoot(), "fixtures", "ufo-url-patch.diff")
        : undefined;

      let inputTokens = 0;
      let outputTokens = 0;
      let estimatedCostUsd = 0;
      let killedTotal = 0;
      let budgetExceeded = false;
      let providerExhausted = false;
      const fallbackState: FallbackState = { stickyUntilMs: 0 };
      const clusterResults: Array<{
        readonly batchHash: string;
        readonly outcome: string;
        readonly killedKeys: readonly string[];
      }> = [];

      for (const cluster of clusters) {
        if (estimatedCostUsd >= parsed.maxCostUsd || inputTokens + outputTokens >= parsed.maxTokens) {
          budgetExceeded = true;
          break;
        }
        const res = await processCluster({
          targetRepoDir: parsed.cwd,
          runsDir,
          cluster,
          memoryStore,
          git,
          runner,
          backend,
          clock,
          offlinePatchPath,
          timeoutMs: parsed.fixerTimeoutMs,
          model: parsed.model,
          fallbackModel: parsed.fallbackModel,
          fallbackState,
        });
        if (res.usage) {
          inputTokens += res.usage.inputTokens;
          outputTokens += res.usage.outputTokens;
          estimatedCostUsd += res.usage.estimatedCostUsd;
        }
        killedTotal += res.killedKeys.length;
        clusterResults.push({
          batchHash: cluster.batchHash,
          outcome: res.outcome,
          killedKeys: res.killedKeys,
        });
        if (res.rateLimitExhausted && killedTotal === 0) {
          providerExhausted = true;
          break;
        }
      }

      let after = baseline;
      let emittedPatchPath: string | null = null;
      if (killedTotal > 0) {
        after = await runStrykerForFile(parsed.cwd, runsDir, parsed.file, runner, undefined, {
          incremental: parsed.incremental,
        });
        const diffRes = await runner.run("git", ["diff", baseSha, "HEAD"], { cwd: parsed.cwd });
        mkdirSync(dirname(patchPath), { recursive: true });
        writeFileSync(patchPath, diffRes.stdout, "utf8");
        emittedPatchPath = patchPath;
        if (!parsed.apply) {
          await runner.run("git", ["reset", "--hard", baseSha], { cwd: parsed.cwd });
        }
      }

      const usage = {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
      };

      const exitCode = budgetExceeded
        ? EXIT_CODES.BUDGET_EXCEEDED
        : providerExhausted
          ? EXIT_CODES.PROVIDER_EXHAUSTED
          : baseline.survived.length > 0 && killedTotal === 0
            ? EXIT_CODES.NO_MUTANTS_KILLED
            : EXIT_CODES.OK;

      const payload = {
        schemaVersion: "1.0",
        command: "fix",
        ok: exitCode === EXIT_CODES.OK,
        cwd: parsed.cwd,
        file: parsed.file,
        backend: backend.name,
        applied: parsed.apply && killedTotal > 0,
        patchPath: emittedPatchPath,
        baseline: {
          totalMutants: baseline.totalMutants,
          killed: baseline.killed,
          timeout: baseline.timeout,
          noCoverage: baseline.noCoverage,
          survivedCount: baseline.survived.length,
          mutationScore: baseline.mutationScore,
        },
        after: {
          totalMutants: after.totalMutants,
          killed: after.killed,
          timeout: after.timeout,
          noCoverage: after.noCoverage,
          survivedCount: after.survived.length,
          mutationScore: after.mutationScore,
        },
        clusters: clusterResults,
        usage,
      };

      if (parsed.json) {
        out(JSON.stringify(payload, null, 2));
      } else {
        out(
          `fix: ${parsed.file} ${baseline.mutationScore}% -> ${after.mutationScore}% (killed=${killedTotal}, patch=${emittedPatchPath ?? "none"})`,
        );
      }
      return exitCode;
    }

    if (parsed.subcommand === "shift") {
      const targetRepoDir = resolve(parsed.cwd, parsed.targetDir ?? ".");
      const runsDir = resolve(parsed.cwd, parsed.runsDir ?? join(".mutant-shift", "runs"));
      const runShift = deps.runShift ?? runMutantShift;
      const backend = deps.backend ?? (parsed.model ? selectFixerBackend(parsed.backend, parsed.model, deps) : undefined);
      const result = await runShift({
        mode: parsed.offlineDrill ? "offline-drill" : parsed.mode,
        targetRepoDir,
        runsDir,
        maxFiles: parsed.maxFiles,
        targetFile: parsed.file,
        targetFiles: parsed.files,
        offlinePatchPath: parsed.offlinePatchPath
          ? resolve(parsed.cwd, parsed.offlinePatchPath)
          : parsed.offlineDrill
            ? resolve(getPackageRoot(), "fixtures", "ufo-url-patch.diff")
            : undefined,
        shiftHours: parsed.shiftHours,
        clusterDelayMs: parsed.clusterDelayMs,
        roundCooldownMs: parsed.roundCooldownMs,
        openPr: parsed.openPr,
        gate: parsed.gate,
        baseBranch: parsed.baseBranch,
        maxCostUsd: parsed.maxCostUsd,
        maxTokens: parsed.maxTokens,
        repeat: parsed.repeat,
        resume: parsed.resume,
        model: parsed.model,
        fallbackModel: parsed.fallbackModel,
        fixerTimeoutMs: parsed.fixerTimeoutMs,
        deps: { runner, git: deps.git, backend, clock: deps.clock },
      });

      const exitCode = result.prGateFailed ? EXIT_CODES.PR_GATE_FAILED : EXIT_CODES.OK;
      if (parsed.json) {
        out(
          JSON.stringify(
            { schemaVersion: "1.0", command: "shift", ok: exitCode === EXIT_CODES.OK, ...result },
            null,
            2,
          ),
        );
      } else {
        out(`shift: ${result.status} — report: ${result.mdPath}`);
      }
      return exitCode;
    }

    // parsed.subcommand === "report"
    const defaultRuns = existsSync(join(parsed.cwd, ".mutant-shift", "runs"))
      ? join(parsed.cwd, ".mutant-shift", "runs")
      : join(parsed.cwd, "runs");
    const runsDir = resolve(parsed.cwd, parsed.runsDir ?? defaultRuns);
    if (!existsSync(runsDir)) {
      const msg = `Runs directory does not exist: ${runsDir}`;
      if (parsed.json) {
        out(JSON.stringify({ schemaVersion: "1.0", command: "report", ok: false, error: msg }));
      } else {
        errOut(msg);
      }
      return EXIT_CODES.CONFIG_OR_ENV_ERROR;
    }

    const genReport = deps.generateReport ?? generateMorningReport;
    const reportPaths = genReport(runsDir);
    if (parsed.json) {
      out(JSON.stringify({ schemaVersion: "1.0", command: "report", ok: true, ...reportPaths }, null, 2));
    } else {
      out(`report: ${reportPaths.mdPath} (${reportPaths.htmlPath})`);
    }
    return EXIT_CODES.OK;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isTestFailure = /initial test run failed|failed to run tests/i.test(message);
    const exitCode = isTestFailure ? EXIT_CODES.TARGET_TESTS_FAILING : EXIT_CODES.UNEXPECTED_ERROR;

    if (parsed.json) {
      out(
        JSON.stringify({
          schemaVersion: "1.0",
          command: parsed.subcommand,
          ok: false,
          error: message,
        }),
      );
    } else {
      errOut(`Error: ${message}`);
    }
    return exitCode;
  }
}

function isExecutedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = EXIT_CODES.UNEXPECTED_ERROR;
    });
}
