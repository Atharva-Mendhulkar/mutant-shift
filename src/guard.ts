import { detectTargetRunner } from "./adapters.js";
import { runStrykerForFile } from "./mutator.js";
import type { GitClient, GuardCheckResult, MutantRecord, ProcessRunner } from "./types.js";

const FORBIDDEN_PATTERNS: ReadonlyArray<{ readonly pattern: RegExp; readonly label: string }> = [
  { pattern: /\.(skip|only|todo)\s*\(/, label: "skipped/focused test (.skip/.only/.todo)" },
  { pattern: /NOSONAR/, label: "NOSONAR suppression" },
  { pattern: /toMatchSnapshot\s*\(/, label: "toMatchSnapshot" },
  { pattern: /toMatchInlineSnapshot\s*\(/, label: "toMatchInlineSnapshot" },
];

const NETWORK_INJECTION_PATTERNS: ReadonlyArray<{ readonly pattern: RegExp; readonly label: string }> = [
  { pattern: /\bchild_process\b/, label: "child_process" },
  { pattern: /\bfetch\s*\(/, label: "fetch(" },
  { pattern: /\bhttp\.request\b/, label: "http.request" },
];

const WEAK_ONLY_MATCHER_RE = /\.(toBeDefined|toBeTruthy|not\.toBeNull)\s*\(/;
const STRONG_EXPECT_RE = /\bexpect\s*\(/;

export function isTempArtifactPath(filePath: string): boolean {
  const norm = filePath.replaceAll("\\", "/");
  return norm === ".mutant-shift-tmp" || norm.startsWith(".mutant-shift-tmp/");
}

export function isTestFilePath(filePath: string): boolean {
  const norm = filePath.replaceAll("\\", "/");
  const inTestDir = norm.startsWith("test/") || norm.startsWith("tests/");
  const isTestName = norm.endsWith(".test.ts") || norm.endsWith(".spec.ts");
  return inTestDir || isTestName;
}

export function validateDiffText(
  changedFiles: readonly string[],
  unifiedZeroDiff: string,
  existingTestContent?: string,
): GuardCheckResult {
  const relevantFiles = changedFiles.filter((file) => !isTempArtifactPath(file));
  if (relevantFiles.length === 0) {
    return { ok: false, reason: "empty diff", changedTestFiles: [] };
  }

  for (const file of relevantFiles) {
    if (!isTestFilePath(file)) {
      return { ok: false, reason: `non-test file modified: ${file}`, changedTestFiles: [] };
    }
  }

  const addedLines = unifiedZeroDiff
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1));

  if (addedLines.length === 0) {
    return { ok: false, reason: "no added test lines", changedTestFiles: [] };
  }

  const joined = addedLines.join("\n");
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(joined)) {
      return { ok: false, reason: `forbidden pattern: ${rule.label}`, changedTestFiles: [] };
    }
  }
  for (const rule of NETWORK_INJECTION_PATTERNS) {
    if (rule.pattern.test(joined) && !(existingTestContent && rule.pattern.test(existingTestContent))) {
      return { ok: false, reason: `forbidden pattern: ${rule.label}`, changedTestFiles: [] };
    }
  }

  const expectLines = addedLines.filter((line) => STRONG_EXPECT_RE.test(line));
  if (expectLines.length === 0) {
    return { ok: false, reason: "zero expect( assertions added", changedTestFiles: [] };
  }

  const hasStrongAssertion = expectLines.some((line) => !WEAK_ONLY_MATCHER_RE.test(line));
  if (!hasStrongAssertion) {
    return {
      ok: false,
      reason: "assertions consist solely of weak presence matchers (toBeDefined/toBeTruthy/not.toBeNull)",
      changedTestFiles: [],
    };
  }

  return { ok: true, changedTestFiles: relevantFiles };
}

export async function runDiffGuardAndProof(options: {
  readonly targetRepoDir: string;
  readonly runsDir: string;
  readonly targetFile: string;
  readonly targetMutants: readonly MutantRecord[];
  readonly git: GitClient;
  readonly runner: ProcessRunner;
}): Promise<GuardCheckResult & { readonly killedKeys: readonly string[] }> {
  const changedFiles = await options.git.diffNameOnly(options.targetRepoDir);
  const diffText = await options.git.diffUnifiedZero(options.targetRepoDir);
  const staticCheck = validateDiffText(changedFiles, diffText);
  if (!staticCheck.ok) {
    return { ...staticCheck, killedKeys: [] };
  }

  const pkgRunner = detectTargetRunner(options.targetRepoDir);
  for (let runIdx = 1; runIdx <= 2; runIdx += 1) {
    const vitestRes = await options.runner.run(
      pkgRunner.command,
      [...pkgRunner.prefixArgs, "vitest", "run"],
      { cwd: options.targetRepoDir, timeoutMs: 180_000 },
    );
    if (vitestRes.exitCode !== 0) {
      return {
        ok: false,
        reason: `vitest anti-flake run ${runIdx}/2 failed (exit=${vitestRes.exitCode})`,
        changedTestFiles: staticCheck.changedTestFiles,
        killedKeys: [],
      };
    }
  }

  const afterReport = await runStrykerForFile(
    options.targetRepoDir,
    options.runsDir,
    options.targetFile,
    options.runner,
  );
  const stillAlive = new Set(afterReport.survived.map((m) => m.key));
  const killedKeys = options.targetMutants.filter((m) => !stillAlive.has(m.key)).map((m) => m.key);

  if (killedKeys.length === 0) {
    return {
      ok: false,
      reason: "no target mutants flipped Survived -> Killed in Stryker proof",
      changedTestFiles: staticCheck.changedTestFiles,
      killedKeys: [],
    };
  }

  return {
    ok: true,
    changedTestFiles: staticCheck.changedTestFiles,
    killedKeys,
  };
}
