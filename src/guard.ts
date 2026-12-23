import { detectTargetRunner } from "./adapters.js";
import { isTempArtifactPath, isTestFilePath, validateDiffText } from "./guard-rules.js";
import { runStrykerForFile } from "./mutator.js";
import type { GitClient, GuardCheckResult, MutantRecord, ProcessRunner } from "./types.js";

export { isTempArtifactPath, isTestFilePath, validateDiffText };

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
