import { existsSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { appendLedgerEvent, writeJsonAtomic } from "./ledger.js";
import type { ActiveProcessEntry, GitClient } from "./types.js";

const ACTIVE_PIDS_FILE = "active-pids.json";

export interface ProcessInspector {
  readProcessMeta(pid: number): { readonly startTime: string; readonly cmdline: string } | undefined;
  killProcessGroup(pgid: number): void;
}

function readLinuxProcMeta(pid: number): { readonly startTime: string; readonly cmdline: string } | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const closeParen = stat.lastIndexOf(")");
    if (closeParen === -1) return undefined;
    const fields = stat.slice(closeParen + 2).trim().split(/\s+/);
    const startTime = fields[19] ?? "";
    const rawCmd = readFileSync(`/proc/${pid}/cmdline`, "utf8");
    const cmdline = rawCmd.replaceAll("\0", " ").trim();
    return startTime ? { startTime, cmdline } : undefined;
  } catch {
    return undefined;
  }
}

export function readPsMeta(pid: number): { readonly startTime: string; readonly cmdline: string } | undefined {
  try {
    const out = execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart=,command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!out) return undefined;
    const parts = out.split(/\s+/);
    const startTime = parts.slice(0, 5).join(" ");
    const cmdline = parts.slice(5).join(" ");
    return { startTime, cmdline };
  } catch {
    return undefined;
  }
}

export const defaultProcessInspector: ProcessInspector = {
  readProcessMeta(pid: number) {
    if (process.platform === "linux") {
      return readLinuxProcMeta(pid);
    }
    return readPsMeta(pid);
  },
  killProcessGroup(pgid: number) {
    if (!Number.isInteger(pgid) || pgid <= 1 || pgid === process.pid) {
      return;
    }
    try {
      process.kill(-pgid, "SIGKILL");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ESRCH") {
        throw err;
      }
    }
  },
};

export function readActivePids(runsDir: string): ActiveProcessEntry[] {
  const filePath = join(runsDir, ACTIVE_PIDS_FILE);
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? (parsed as ActiveProcessEntry[]) : [];
  } catch {
    return [];
  }
}

export function registerActivePid(
  runsDir: string,
  pid: number,
  label: string,
  inspector: ProcessInspector = defaultProcessInspector,
): void {
  const meta = inspector.readProcessMeta(pid);
  if (!meta) return;
  const entries = readActivePids(runsDir).filter((e) => e.pid !== pid);
  entries.push({ pid, pgid: pid, startTime: meta.startTime, cmdline: meta.cmdline, label });
  writeJsonAtomic(join(runsDir, ACTIVE_PIDS_FILE), entries);
}

export function unregisterActivePid(runsDir: string, pid: number): void {
  const entries = readActivePids(runsDir).filter((e) => e.pid !== pid);
  writeJsonAtomic(join(runsDir, ACTIVE_PIDS_FILE), entries);
}

function isSameProcess(
  recorded: ActiveProcessEntry,
  live: { readonly startTime: string; readonly cmdline: string } | undefined,
): boolean {
  if (!live) return false;
  return recorded.startTime === live.startTime && recorded.cmdline === live.cmdline;
}

export async function reconcileOnStartup(
  targetRepoDir: string,
  runsDir: string,
  git: GitClient,
  inspector: ProcessInspector = defaultProcessInspector,
): Promise<{ readonly killedPgids: readonly number[]; readonly cleanedTmp: boolean }> {
  const entries = readActivePids(runsDir);
  const killedPgids: number[] = [];

  for (const entry of entries) {
    const live = inspector.readProcessMeta(entry.pid);
    if (isSameProcess(entry, live)) {
      inspector.killProcessGroup(entry.pgid);
      killedPgids.push(entry.pgid);
    }
  }
  writeJsonAtomic(join(runsDir, ACTIVE_PIDS_FILE), []);

  const strykerTmp = join(targetRepoDir, ".stryker-tmp");
  const cleanedTmp = existsSync(strykerTmp);
  if (cleanedTmp) {
    rmSync(strykerTmp, { recursive: true, force: true });
  }

  await git.resetHardClean(targetRepoDir, ["reports/", "stryker.config.json"]);

  appendLedgerEvent(runsDir, {
    type: "crash_reconciled",
    data: { killedPgids, cleanedTmp, targetRepoDir },
  });

  return { killedPgids, cleanedTmp };
}
