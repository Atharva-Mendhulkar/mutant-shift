import { appendLedgerEvent } from "./ledger.js";
import type { Clock, GitClient, ProcessRunner, SonarClient } from "./types.js";

export interface PrResult {
  readonly prNumber: number;
  readonly url: string;
  readonly gateStatus: string;
  readonly promoted: boolean;
}

export async function detectDefaultBranch(runner: ProcessRunner, cwd: string): Promise<string> {
  const res = await runner.run("git", ["symbolic-ref", "refs/remotes/origin/HEAD"], { cwd });
  if (res.exitCode !== 0) return "main";
  const trimmed = res.stdout.trim();
  const prefix = "refs/remotes/origin/";
  if (trimmed.startsWith(prefix) && trimmed.length > prefix.length) {
    return trimmed.slice(prefix.length);
  }
  return "main";
}

async function findExistingPr(
  runner: ProcessRunner,
  cwd: string,
  repo: string,
  branch: string,
): Promise<{ readonly number: number; readonly url: string } | undefined> {
  const res = await runner.run(
    "gh",
    ["pr", "list", "--repo", repo, "--head", branch, "--json", "number,url", "--limit", "1"],
    { cwd },
  );
  if (res.exitCode !== 0) return undefined;
  try {
    const arr = JSON.parse(res.stdout) as Array<{ number?: number; url?: string }>;
    if (arr.length > 0 && arr[0].number && arr[0].url) {
      return { number: arr[0].number, url: arr[0].url };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function publishFilePr(options: {
  readonly targetRepoDir: string;
  readonly runsDir: string;
  readonly file: string;
  readonly branch: string;
  readonly githubRepo: string;
  readonly sonarProjectKey: string;
  readonly baselineScore: number;
  readonly afterScore: number;
  readonly killedCount: number;
  readonly git: GitClient;
  readonly runner: ProcessRunner;
  readonly sonar?: SonarClient;
  readonly clock: Clock;
  readonly maxPollMs?: number;
  readonly gate?: "none" | "ci" | "sonar";
  readonly baseBranch?: string;
}): Promise<PrResult> {
  const {
    targetRepoDir,
    runsDir,
    file,
    branch,
    githubRepo,
    sonarProjectKey,
    git,
    runner,
    sonar,
    clock,
  } = options;
  const gateMode = options.gate ?? "sonar";
  const baseBranch = options.baseBranch ?? "main";

  await git.pushForceWithLease(targetRepoDir, branch);
  const headSha = await git.headSha(targetRepoDir);

  let pr = await findExistingPr(runner, targetRepoDir, githubRepo, branch);
  const gateLabel = gateMode === "none" ? "Draft Only" : gateMode === "ci" ? "CI Checks" : "SonarQube Gate";
  const pendingBody = [
    `## Mutant Shift: \`${file}\``,
    `- **Commit SHA:** \`${headSha}\``,
    `- **Mutation Score:** ${options.baselineScore}% -> ${options.afterScore}% (+${options.killedCount} killed)`,
    `- **${gateLabel}:** ${gateMode === "none" ? "DRAFT_ONLY" : "Pending"}`,
  ].join("\n");

  if (!pr) {
    const createRes = await runner.run(
      "gh",
      [
        "pr",
        "create",
        "--repo",
        githubRepo,
        "--head",
        branch,
        "--base",
        baseBranch,
        "--draft",
        "--title",
        `test(mutant-shift): strengthen tests for ${file}`,
        "--body",
        pendingBody,
      ],
      { cwd: targetRepoDir },
    );
    if (createRes.exitCode !== 0) {
      throw new Error(`gh pr create failed: ${createRes.stderr}`);
    }
    const url = createRes.stdout.trim();
    const numMatch = /\/pull\/(\d+)/.exec(url);
    pr = { number: numMatch ? Number.parseInt(numMatch[1], 10) : 0, url };
  }

  appendLedgerEvent(runsDir, {
    type: "pr_opened",
    data: { file, branch, prNumber: pr.number, url: pr.url, headSha },
  });

  if (gateMode === "none") {
    return { prNumber: pr.number, url: pr.url, gateStatus: "DRAFT_ONLY", promoted: false };
  }

  let gateStatus = "PENDING";
  if (gateMode === "ci" && pr.number > 0) {
    const deadline = clock.now().getTime() + (options.maxPollMs ?? 480_000);
    while (clock.now().getTime() < deadline) {
      const checksRes = await runner.run(
        "gh",
        ["pr", "checks", String(pr.number), "--repo", githubRepo, "--json", "name,state,bucket"],
        { cwd: targetRepoDir },
      );
      if (checksRes.exitCode === 0) {
        try {
          const checks = JSON.parse(checksRes.stdout) as Array<{ bucket?: string; state?: string }>;
          if (checks.length > 0) {
            const hasFail = checks.some((c) => c.bucket === "fail" || c.bucket === "cancel");
            const hasPending = checks.some((c) => c.bucket === "pending");
            if (hasFail) {
              gateStatus = "ERROR";
              break;
            }
            if (!hasPending) {
              gateStatus = "OK";
              break;
            }
          }
        } catch {
          // Ignore malformed output and keep polling
        }
      }
      await clock.sleep(15_000);
    }
  } else if (gateMode === "sonar" && sonar && sonarProjectKey && pr.number > 0) {
    const deadline = clock.now().getTime() + (options.maxPollMs ?? 480_000);
    while (clock.now().getTime() < deadline) {
      const gate = await sonar.getPrQualityGate(sonarProjectKey, pr.number);
      if (gate.commitSha === headSha && (gate.status === "OK" || gate.status === "ERROR")) {
        gateStatus = gate.status;
        break;
      }
      await clock.sleep(15_000);
    }
  }

  const finalBody = [
    `## Mutant Shift: \`${file}\``,
    `- **Commit SHA:** \`${headSha}\``,
    `- **Mutation Score:** ${options.baselineScore}% -> ${options.afterScore}% (+${options.killedCount} killed)`,
    `- **${gateLabel}:** ${gateStatus}`,
    `- **Policy:** 1-strike per cluster (unverified/equivalent clusters skipped)`,
  ].join("\n");

  if (pr.number > 0) {
    await runner.run(
      "gh",
      ["pr", "edit", String(pr.number), "--repo", githubRepo, "--body", finalBody],
      { cwd: targetRepoDir },
    );
  }

  let promoted = false;
  if (gateStatus === "OK" && pr.number > 0) {
    const readyRes = await runner.run(
      "gh",
      ["pr", "ready", String(pr.number), "--repo", githubRepo],
      { cwd: targetRepoDir },
    );
    promoted = readyRes.exitCode === 0;
  }

  appendLedgerEvent(runsDir, {
    type: promoted ? "pr_promoted" : "pr_gate_failed",
    data: { file, prNumber: pr.number, url: pr.url, gateStatus, promoted, headSha },
  });

  return { prNumber: pr.number, url: pr.url, gateStatus, promoted };
}
