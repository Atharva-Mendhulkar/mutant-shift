import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { writeJsonAtomic } from "../src/ledger.js";
import {
  defaultProcessInspector,
  readActivePids,
  readPsMeta,
  reconcileOnStartup,
  registerActivePid,
  unregisterActivePid,
} from "../src/reconciler.js";
import type { GitClient } from "../src/types.js";

function makeFakeGit(): GitClient & { readonly cleanExcludes: string[][] } {
  const cleanExcludes: string[][] = [];
  return {
    cleanExcludes,
    async headSha() {
      return "deadbeef";
    },
    async checkoutBranch() {},
    async diffNameOnly() {
      return [];
    },
    async diffUnifiedZero() {
      return "";
    },
    async stageFiles() {},
    async commit() {},
    async pushForceWithLease() {},
    async resetHardClean(_cwd, excludes = []) {
      cleanExcludes.push([...excludes]);
    },
    async applyPatch() {},
  };
}

describe("reconciler", () => {
  test("kills matching PGID, skips PID reuse mismatch, cleans .stryker-tmp, preserves reports/", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-rec-"));
    const target = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(join(target, ".stryker-tmp"), { recursive: true });

    const killed: number[] = [];
    const inspector = {
      readProcessMeta(pid: number) {
        if (pid === 4242) return { startTime: "1000", cmdline: "pnpm exec stryker run" };
        if (pid === 9999) return { startTime: "2000", cmdline: "node other.js" };
        return undefined;
      },
      killProcessGroup(pgid: number) {
        killed.push(pgid);
      },
    };

    registerActivePid(runs, 4242, "stryker:src/url.ts", inspector);
    expect(readActivePids(runs)).toHaveLength(1);

    writeJsonAtomic(join(runs, "active-pids.json"), [
      { pid: 4242, pgid: 4242, startTime: "1000", cmdline: "pnpm exec stryker run", label: "live" },
      { pid: 9999, pgid: 9999, startTime: "1000", cmdline: "pnpm exec stryker run", label: "reused" },
    ]);

    const git = makeFakeGit();
    const res = await reconcileOnStartup(target, runs, git, inspector);
    expect(res.killedPgids).toEqual([4242]);
    expect(killed).toEqual([4242]);
    expect(res.cleanedTmp).toBe(true);
    expect(git.cleanExcludes).toEqual([["reports/", "stryker.config.json"]]);
    expect(readActivePids(runs)).toEqual([]);

    unregisterActivePid(runs, 4242);
    rmSync(dir, { recursive: true, force: true });
  });

  test("defaultProcessInspector guards invalid PGIDs (0, 1, self) and ignores ESRCH", () => {
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
      const err = new Error("ESRCH") as NodeJS.ErrnoException;
      err.code = "ESRCH";
      throw err;
    });

    defaultProcessInspector.killProcessGroup(0);
    defaultProcessInspector.killProcessGroup(1);
    defaultProcessInspector.killProcessGroup(process.pid);
    expect(killSpy).not.toHaveBeenCalled();

    expect(() => defaultProcessInspector.killProcessGroup(999_999)).not.toThrow();
    expect(killSpy).toHaveBeenCalledWith(-999_999, "SIGKILL");
    killSpy.mockRestore();

    const selfMeta = defaultProcessInspector.readProcessMeta(process.pid);
    expect(selfMeta?.cmdline.length).toBeGreaterThan(0);
    expect(readPsMeta(process.pid)?.cmdline.length).toBeGreaterThan(0);
    expect(defaultProcessInspector.readProcessMeta(999_999_999)).toBeUndefined();
  });
});
