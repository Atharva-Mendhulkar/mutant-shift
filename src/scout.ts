import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { appendLedgerEvent } from "./ledger.js";
import type { FileCoverageEntry, SonarClient } from "./types.js";

export function isEligibleSourceFile(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/");
  if (!normalized.startsWith("src/") || !normalized.endsWith(".ts")) {
    return false;
  }
  if (
    normalized.endsWith("/index.ts") ||
    normalized === "src/index.ts" ||
    normalized.endsWith(".d.ts") ||
    normalized.endsWith(".test.ts") ||
    normalized.endsWith(".spec.ts")
  ) {
    return false;
  }
  return true;
}

export function listAllSrcFiles(targetRepoDir: string): string[] {
  const srcRoot = join(targetRepoDir, "src");
  const results: string[] = [];

  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else {
        const rel = relative(targetRepoDir, fullPath).replaceAll("\\", "/");
        if (isEligibleSourceFile(rel)) {
          results.push(rel);
        }
      }
    }
  }

  walk(srcRoot);
  return results.sort((a, b) => a.localeCompare(b));
}

export function rankFilesByCoverage(
  diskFiles: readonly string[],
  sonarCoverages: readonly FileCoverageEntry[],
): FileCoverageEntry[] {
  const covMap = new Map<string, number>();
  for (const item of sonarCoverages) {
    if (isEligibleSourceFile(item.file)) {
      covMap.set(item.file, item.lineCoverage);
    }
  }

  return diskFiles
    .map((file) => ({ file, lineCoverage: covMap.get(file) ?? 0 }))
    .sort((a, b) => b.lineCoverage - a.lineCoverage || a.file.localeCompare(b.file));
}

export async function runScout(
  targetRepoDir: string,
  runsDir: string,
  projectKey: string,
  sonar?: SonarClient,
): Promise<readonly FileCoverageEntry[]> {
  const diskFiles = listAllSrcFiles(targetRepoDir);
  let sonarCoverages: readonly FileCoverageEntry[] = [];

  if (sonar && projectKey) {
    sonarCoverages = await sonar.getFileLineCoverages(projectKey);
  }

  const queue = rankFilesByCoverage(diskFiles, sonarCoverages);
  appendLedgerEvent(runsDir, {
    type: "scout_completed",
    data: { fileCount: queue.length, queue },
  });
  return queue;
}
