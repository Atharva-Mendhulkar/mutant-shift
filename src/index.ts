import { resolve } from "node:path";
import { runMutantShift, type ShiftOptions } from "./workflow.js";

function readArg(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

export function parseCliArgs(args: readonly string[]): ShiftOptions {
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
  const shiftHoursRaw = readArg(args, "--shift-hours");
  const shiftHours = shiftHoursRaw ? Number.parseFloat(shiftHoursRaw) : undefined;
  const clusterDelayRaw = readArg(args, "--cluster-delay-ms");
  const clusterDelayMs = clusterDelayRaw
    ? Number.parseInt(clusterDelayRaw, 10)
    : shiftHours !== undefined
      ? 30_000
      : 0;
  const roundCooldownRaw = readArg(args, "--round-cooldown-ms");
  const roundCooldownMs = roundCooldownRaw
    ? Number.parseInt(roundCooldownRaw, 10)
    : shiftHours !== undefined
      ? 180_000
      : 0;

  return {
    mode,
    targetRepoDir,
    runsDir,
    maxFiles,
    targetFile,
    offlinePatchPath,
    shiftHours,
    clusterDelayMs,
    roundCooldownMs,
  };
}

async function main(): Promise<void> {
  const result = await runMutantShift(parseCliArgs(process.argv.slice(2)));
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
