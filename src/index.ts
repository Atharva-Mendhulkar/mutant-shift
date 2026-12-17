import { resolve } from "node:path";
import { runMutantShift } from "./workflow.js";

function readArg(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const modeArg = readArg(args, "--mode");
  const mode = modeArg === "offline-drill" ? "offline-drill" : "live";

  const targetRepoDir =
    readArg(args, "--target") ??
    process.env.TARGET_REPO_DIR ??
    resolve("..", "night-shift-benchmark", "ufo");
  const runsDir = readArg(args, "--runs") ?? resolve("runs");
  const maxFilesRaw = readArg(args, "--max-files");
  const maxFiles = maxFilesRaw ? Number.parseInt(maxFilesRaw, 10) : mode === "offline-drill" ? 1 : undefined;
  const targetFile = readArg(args, "--file");
  const offlinePatchPath =
    mode === "offline-drill" ? resolve("fixtures", "ufo-url-patch.diff") : undefined;

  const result = await runMutantShift({
    mode,
    targetRepoDir,
    runsDir,
    maxFiles,
    targetFile,
    offlinePatchPath,
  });

  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
