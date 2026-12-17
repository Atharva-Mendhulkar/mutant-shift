import { appendLedgerEvent } from "./ledger.js";
import type { Clock, GitClient, ProcessRunner, SonarClient } from "./types.js";

export interface PrResult {
  readonly prNumber: number;
  readonly url: string;
  readonly gateStatus: string;
  readonly promoted: boolean;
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

  await git.pushForceWithLease(targetRepoDir, branch);
  const headSha = await git.headSha(targetRepoDir);

  let pr = await findExistingPr(runner, targetRepoDir, githubRepo, branch);
  const pendingBody = [
    `## Mutant Shift: \`${file}\``,
    `- **Commit SHA:** \`${headSha}\``,
    `- **Mutation Score:** ${options.baselineScore}% -> ${options.afterScore}% (+${options.killedCount} killed)`,
    `- **SonarQube Gate:** Pending`,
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
        "main",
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

  let gateStatus = "PENDING";
  if (sonar && sonarProjectKey && pr.number > 0) {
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
    `- **SonarQube Gate:** ${gateStatus}`,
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
