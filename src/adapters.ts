import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  CommandSubagentRunner,
  LocalSandbox,
  createShellSubagentProfile,
} from "@future-agi/omega-core";
import type {
  Clock,
  CommandResult,
  FileCoverageEntry,
  GitClient,
  ProcessRunner,
  SonarClient,
  TirionRunner,
} from "./types.js";

export const systemClock: Clock = {
  now: () => new Date(),
  sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export function detectTargetRunner(targetRepoDir: string): {
  readonly command: string;
  readonly prefixArgs: readonly string[];
} {
  const override = process.env.TARGET_PKG_RUNNER;
  if (override === "pnpm") return { command: "pnpm", prefixArgs: ["exec"] };
  if (override === "npx") return { command: "npx", prefixArgs: [] };
  if (existsSync(join(targetRepoDir, "pnpm-lock.yaml"))) {
    return { command: "pnpm", prefixArgs: ["exec"] };
  }
  return { command: "npx", prefixArgs: [] };
}

export function createProcessRunner(): ProcessRunner {
  return {
    run(command, args, options = {}) {
      return new Promise<CommandResult>((resolve, reject) => {
        const child = spawn(command, [...args], {
          cwd: options.cwd,
          env: options.env ?? process.env,
          detached: options.detached ?? false,
          stdio: ["ignore", "pipe", "pipe"],
        });

        if (child.pid !== undefined && options.onSpawn) {
          options.onSpawn(child.pid);
        }

        let stdout = "";
        let stderr = "";
        let timedOut = false;

        child.stdout?.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });

        const timer = options.timeoutMs
          ? setTimeout(() => {
              timedOut = true;
              if (options.detached && child.pid) {
                try {
                  process.kill(-child.pid, "SIGKILL");
                } catch {
                  child.kill("SIGKILL");
                }
              } else {
                child.kill("SIGKILL");
              }
            }, options.timeoutMs)
          : undefined;

        child.on("error", (err) => {
          if (timer) clearTimeout(timer);
          reject(err);
        });

        child.on("close", (code) => {
          if (timer) clearTimeout(timer);
          resolve({ exitCode: code ?? 1, stdout, stderr, timedOut });
        });
      });
    },
  };
}

async function execGit(runner: ProcessRunner, cwd: string, args: readonly string[]): Promise<string> {
  const res = await runner.run("git", args, { cwd });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${res.exitCode}): ${res.stderr.trim()}`);
  }
  return res.stdout;
}

export function createGitClient(runner: ProcessRunner): GitClient {
  return {
    async headSha(cwd) {
      return (await execGit(runner, cwd, ["rev-parse", "HEAD"])).trim();
    },
    async checkoutBranch(cwd, branch) {
      const check = await runner.run("git", ["rev-parse", "--verify", branch], { cwd });
      if (check.exitCode === 0) {
        await execGit(runner, cwd, ["checkout", branch]);
      } else {
        await execGit(runner, cwd, ["checkout", "-b", branch]);
      }
    },
    async diffNameOnly(cwd) {
      const out = await execGit(runner, cwd, ["diff", "--name-only"]);
      return out
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    },
    async diffUnifiedZero(cwd) {
      return execGit(runner, cwd, ["diff", "-U0"]);
    },
    async stageFiles(cwd, files) {
      if (files.length === 0) return;
      await execGit(runner, cwd, ["add", "--", ...files]);
    },
    async commit(cwd, message) {
      await execGit(runner, cwd, ["commit", "-m", message]);
    },
    async pushForceWithLease(cwd, branch) {
      await execGit(runner, cwd, ["push", "--force-with-lease", "-u", "origin", branch]);
    },
    async resetHardClean(cwd, excludes = []) {
      await execGit(runner, cwd, ["reset", "--hard"]);
      const cleanArgs = ["clean", "-fd", ...excludes.flatMap((e) => ["-e", e])];
      await execGit(runner, cwd, cleanArgs);
    },
    async applyPatch(cwd, patchPath) {
      await execGit(runner, cwd, ["apply", "--check", patchPath]);
      await execGit(runner, cwd, ["apply", patchPath]);
    },
  };
}

export function createSonarClient(token: string, baseUrl = "https://sonarcloud.io"): SonarClient {
  const headers = { Authorization: `Bearer ${token}` };

  return {
    async getFileLineCoverages(projectKey) {
      const url = `${baseUrl}/api/measures/component_tree?component=${encodeURIComponent(projectKey)}&metricKeys=line_coverage&qualifiers=FIL&ps=500`;
      const res = await fetch(url, { headers });
      if (!res.ok) {
        throw new Error(`SonarQube component_tree failed: HTTP ${res.status}`);
      }
      const body = (await res.json()) as {
        components?: Array<{ path?: string; measures?: Array<{ metric?: string; value?: string }> }>;
      };
      const results: FileCoverageEntry[] = [];
      for (const comp of body.components ?? []) {
        if (!comp.path) continue;
        const measure = comp.measures?.find((m) => m.metric === "line_coverage");
        const cov = measure?.value ? Number.parseFloat(measure.value) : 0;
        results.push({ file: comp.path, lineCoverage: Number.isFinite(cov) ? cov : 0 });
      }
      return results;
    },

    async getPrQualityGate(projectKey, prNumber) {
      const listUrl = `${baseUrl}/api/project_pull_requests/list?project=${encodeURIComponent(projectKey)}`;
      const listRes = await fetch(listUrl, { headers });
      if (listRes.status === 404) return { status: "PENDING" };
      if (!listRes.ok) throw new Error(`SonarQube PR list failed: HTTP ${listRes.status}`);

      const listBody = (await listRes.json()) as {
        pullRequests?: Array<{ key?: string; commit?: { sha?: string } }>;
      };
      const prEntry = listBody.pullRequests?.find((pr) => pr.key === String(prNumber));
      if (!prEntry) return { status: "PENDING" };

      const gateUrl = `${baseUrl}/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}&pullRequest=${prNumber}`;
      const gateRes = await fetch(gateUrl, { headers });
      if (gateRes.status === 404) return { status: "PENDING", commitSha: prEntry.commit?.sha };
      if (!gateRes.ok) throw new Error(`SonarQube qualitygate failed: HTTP ${gateRes.status}`);

      const gateBody = (await gateRes.json()) as { projectStatus?: { status?: string } };
      return {
        status: gateBody.projectStatus?.status ?? "PENDING",
        commitSha: prEntry.commit?.sha,
      };
    },
  };
}

export function createOmegaTirionRunner(
  tirionCmd = process.env.TIRION_CMD ?? "tirion",
): TirionRunner {
  const runner = new CommandSubagentRunner();

  // Privileged tokens that must NEVER be passed to Tirion child process
  const PRIVILEGED_TOKENS = new Set(["SONAR_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"]);
  const AWS_ENV_VARS = new Set([
    "AWS_PROFILE",
    "AWS_REGION",
    "AWS_DEFAULT_REGION",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_BEARER_TOKEN_BEDROCK",
  ]);

  return {
    async run({ cwd, promptFileRelative, timeoutMs, model }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      const env: Record<string, string> = {};
      for (const [key, val] of Object.entries(process.env)) {
        if (
          val !== undefined &&
          !PRIVILEGED_TOKENS.has(key) &&
          (key === "HOME" ||
            key === "PATH" ||
            key.startsWith("TIRION_") ||
            AWS_ENV_VARS.has(key) ||
            key.endsWith("_API_KEY"))
        ) {
          env[key] = val;
        }
      }

      const internalTimeoutMs = timeoutMs > 60_000 ? timeoutMs - 30_000 : timeoutMs;
      const timeoutSeconds = Math.max(1, Math.floor(internalTimeoutMs / 1000));
      const permissionMode = process.env.TIRION_PERMISSION_MODE ?? "allow-and-record";
      const selectedModel = model ?? (process.env.TIRION_MODEL || undefined);
      const providerPrefixMatch = selectedModel
        ? /^(ollama|omlx|openrouter|bedrock|lmstudio|vllm|llamacpp):(.+)$/.exec(selectedModel)
        : null;
      const modelArgs = providerPrefixMatch
        ? ["--build-provider-profile", providerPrefixMatch[1], "--build-base-model", providerPrefixMatch[2]]
        : selectedModel
          ? ["--build-base-model", selectedModel]
          : [];
      // TIRION_TIMEOUT_MS is respected via the timeoutMs parameter passed from processCluster;
      // the Math.floor((timeoutMs - 30_000) / 1000) conversion to seconds for --timeout is preserved.

      const profile = createShellSubagentProfile({
        id: "tirion-worker",
        name: "Headless Tirion Worker",
        command: tirionCmd,
        args: [
          "--prompt",
          `@${promptFileRelative}`,
          "--prompt-permission-mode",
          permissionMode,
          "--format",
          "result-json",
          "--timeout",
          String(timeoutSeconds),
          ...modelArgs,
        ],
        env,
        timeoutMs,
      });

      const sandbox = new LocalSandbox({ mode: "local", root: cwd, inheritEnv: false });
      try {
        const result = await runner.run({
          task: `Mutant-Shift cluster for ${promptFileRelative}`,
          profile,
          sandbox,
          cwd,
          timeoutMs,
          signal: controller.signal,
        });
        return {
          exitCode: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
          timedOut: result.timedOut,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
