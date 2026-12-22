import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { EXIT_CODES, parseCliArgs, runCli } from "../src/cli.js";
import type { Clock, GitClient, ProcessRunner } from "../src/types.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ms-cli-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function captureIo() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (t: string) => out.push(t),
    stderr: (t: string) => err.push(t),
  };
}

describe("cli", () => {
  test("parses global flags and subcommands", () => {
    const parsed = parseCliArgs(
      ["scan", "--cwd", "sub", "--json", "--verbose", "--no-color", "--max-files", "2"],
      "/tmp/base",
    );
    expect(parsed.subcommand).toBe("scan");
    expect(parsed.cwd).toBe("/tmp/base/sub");
    expect(parsed.json).toBe(true);
    expect(parsed.verbose).toBe(true);
    expect(parsed.noColor).toBe(true);
    expect(parsed.maxFiles).toBe(2);

    const posParsed = parseCliArgs(["scan", "src/query.ts", "--json"], "/tmp/base");
    expect(posParsed.subcommand).toBe("scan");
    expect(posParsed.file).toBe("src/query.ts");

    const fixParsed = parseCliArgs(
      [
        "fix",
        "src/query.ts",
        "--apply",
        "--patch-out",
        "out.patch",
        "--backend",
        "openai-compat",
        "--model",
        "gpt-4o-mini",
        "--fallback-model",
        "qwen",
        "--max-clusters",
        "3",
        "--max-cost-usd",
        "0.5",
        "--max-tokens",
        "50000",
        "--fixer-timeout-ms",
        "60000",
        "--allow-dirty",
        "--offline-drill",
      ],
      "/tmp/base",
    );
    expect(fixParsed.subcommand).toBe("fix");
    expect(fixParsed.apply).toBe(true);
    expect(fixParsed.patchOut).toBe("out.patch");
    expect(fixParsed.backend).toBe("openai-compat");
    expect(fixParsed.model).toBe("gpt-4o-mini");
    expect(fixParsed.fallbackModel).toBe("qwen");
    expect(fixParsed.maxClusters).toBe(3);
    expect(fixParsed.maxCostUsd).toBe(0.5);
    expect(fixParsed.maxTokens).toBe(50000);
    expect(fixParsed.fixerTimeoutMs).toBe(60000);
    expect(fixParsed.allowDirty).toBe(true);
    expect(fixParsed.offlineDrill).toBe(true);
  });

  test("handles --help, --version, unknown commands, and missing --cwd", async () => {
    const io1 = captureIo();
    expect(await runCli(["--help"], io1)).toBe(EXIT_CODES.OK);
    expect(io1.out.join("\n")).toContain("Usage: mutant-shift");

    const io2 = captureIo();
    expect(await runCli(["--version", "--json"], io2)).toBe(EXIT_CODES.OK);
    const verJson = JSON.parse(io2.out.join("\n")) as { schemaVersion: string; version: string };
    expect(verJson.schemaVersion).toBe("1.0");
    expect(verJson.version).toMatch(/^\d+\.\d+\.\d+/);

    const io3 = captureIo();
    expect(await runCli(["bogus", "--json"], io3)).toBe(EXIT_CODES.CONFIG_OR_ENV_ERROR);
    expect(JSON.parse(io3.out.join("\n")).ok).toBe(false);

    const io4 = captureIo();
    expect(await runCli(["doctor", "--cwd", "/nonexistent/path/xyz", "--json"], io4)).toBe(
      EXIT_CODES.CONFIG_OR_ENV_ERROR,
    );
  });

  test("doctor returns exit 2 when vitest config missing, 0 when tests pass, 3 when tests fail", async () => {
    const repo = makeTempDir();
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");

    const ioNoConfig = captureIo();
    expect(await runCli(["doctor", "--cwd", repo, "--json"], ioNoConfig)).toBe(
      EXIT_CODES.CONFIG_OR_ENV_ERROR,
    );
    const noCfgJson = JSON.parse(ioNoConfig.out.join("\n"));
    expect(noCfgJson.schemaVersion).toBe("1.0");
    expect(noCfgJson.ok).toBe(false);

    writeFileSync(join(repo, "vitest.config.ts"), "export default {};\n");

    const passingRunner: ProcessRunner = {
      async run() {
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    };
    const ioPass = captureIo();
    expect(await runCli(["doctor", "--cwd", repo, "--json"], { ...ioPass, runner: passingRunner })).toBe(
      EXIT_CODES.OK,
    );
    const passJson = JSON.parse(ioPass.out.join("\n"));
    expect(passJson.schemaVersion).toBe("1.0");
    expect(passJson.command).toBe("doctor");
    expect(passJson.ok).toBe(true);
    expect(passJson.vitestConfig).toBe("vitest.config.ts");

    const failingRunner: ProcessRunner = {
      async run() {
        return { exitCode: 1, stdout: "", stderr: "1 failed" };
      },
    };
    const ioFail = captureIo();
    expect(await runCli(["doctor", "--cwd", repo, "--json"], { ...ioFail, runner: failingRunner })).toBe(
      EXIT_CODES.TARGET_TESTS_FAILING,
    );
    expect(JSON.parse(ioFail.out.join("\n")).ok).toBe(false);
  });

  test("scan runs deterministic Stryker scan without LLM and emits schemaVersion 1.0 JSON", async () => {
    const repo = makeTempDir();
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "vitest.config.ts"), "export default {};\n");
    writeFileSync(join(repo, "src", "math.ts"), "export const add = (a: number, b: number) => a + b;\n");

    const ioDry = captureIo();
    expect(await runCli(["scan", "--cwd", repo, "--dry-run", "--json"], ioDry)).toBe(EXIT_CODES.OK);
    const dryJson = JSON.parse(ioDry.out.join("\n"));
    expect(dryJson.schemaVersion).toBe("1.0");
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.discoveredFiles).toEqual(["src/math.ts"]);

    const strykerRunner: ProcessRunner = {
      async run(_cmd, _args, options) {
        const cwd = options?.cwd ?? repo;
        mkdirSync(join(cwd, "reports", "mutation"), { recursive: true });
        writeFileSync(
          join(cwd, "reports", "mutation", "mutation.json"),
          JSON.stringify({
            files: {
              "src/math.ts": {
                mutants: [
                  {
                    mutatorName: "ArithmeticOperator",
                    replacement: "-",
                    status: "Survived",
                    location: { start: { line: 1, column: 42 }, end: { line: 1, column: 43 } },
                  },
                ],
              },
            },
          }),
        );
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    const ioScan = captureIo();
    expect(await runCli(["scan", "--cwd", repo, "--json"], { ...ioScan, runner: strykerRunner })).toBe(
      EXIT_CODES.OK,
    );
    const scanJson = JSON.parse(ioScan.out.join("\n"));
    expect(scanJson.schemaVersion).toBe("1.0");
    expect(scanJson.command).toBe("scan");
    expect(scanJson.filesScanned).toBe(1);
    expect(scanJson.results[0].survivedCount).toBe(1);
    expect(scanJson.results[0].clusters).toHaveLength(1);

    const brokenRunner: ProcessRunner = {
      async run() {
        return { exitCode: 1, stdout: "", stderr: "Initial test run failed" };
      },
    };
    const ioBroken = captureIo();
    expect(await runCli(["scan", "--cwd", repo, "--json"], { ...ioBroken, runner: brokenRunner })).toBe(
      EXIT_CODES.TARGET_TESTS_FAILING,
    );
  });

  test("shift and report subcommands wire to runMutantShift and generateMorningReport", async () => {
    const repo = makeTempDir();
    const runsDir = join(repo, ".mutant-shift", "runs");
    mkdirSync(runsDir, { recursive: true });

    const ioShift = captureIo();
    const shiftCode = await runCli(
      ["shift", "--cwd", repo, "--mode", "offline-drill", "--max-files", "1", "--json"],
      {
        ...ioShift,
        async runShift(opts) {
          expect(opts.mode).toBe("offline-drill");
          expect(opts.maxFiles).toBe(1);
          return {
            status: "completed",
            mdPath: join(opts.runsDir, "morning-report.md"),
            htmlPath: join(opts.runsDir, "morning-report.html"),
          };
        },
      },
    );
    expect(shiftCode).toBe(EXIT_CODES.OK);
    const shiftJson = JSON.parse(ioShift.out.join("\n"));
    expect(shiftJson.schemaVersion).toBe("1.0");
    expect(shiftJson.command).toBe("shift");
    expect(shiftJson.status).toBe("completed");

    const ioReport = captureIo();
    const reportCode = await runCli(["report", "--cwd", repo, "--json"], {
      ...ioReport,
      generateReport(dir) {
        expect(dir).toBe(runsDir);
        return {
          mdPath: join(dir, "morning-report.md"),
          htmlPath: join(dir, "morning-report.html"),
        };
      },
    });
    expect(reportCode).toBe(EXIT_CODES.OK);
    const reportJson = JSON.parse(ioReport.out.join("\n"));
    expect(reportJson.schemaVersion).toBe("1.0");
    expect(reportJson.command).toBe("report");

    const ioMissingRuns = captureIo();
    expect(
      await runCli(["report", "--cwd", repo, "--runs", "missing-runs", "--json"], ioMissingRuns),
    ).toBe(EXIT_CODES.CONFIG_OR_ENV_ERROR);
  });

  test("fix enforces dirty-tree exit 2, baseline test exit 3, budget exit 5, no-killed exit 4, provider exit 6, and offline-drill patch generation", async () => {
    const repo = makeTempDir();
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "test"), { recursive: true });
    mkdirSync(join(repo, "fixtures"), { recursive: true });
    writeFileSync(join(repo, "vitest.config.ts"), "export default {};\n");
    writeFileSync(join(repo, "src", "math.ts"), "export const add = (a: number, b: number) => a + b;\n");
    writeFileSync(join(repo, "test", "math.test.ts"), "import { expect, test } from 'vitest';\n");
    writeFileSync(join(repo, "fixtures", "ufo-url-patch.diff"), "diff --git a/test/math.test.ts b/test/math.test.ts\n");

    const fastClock: Clock = { now: () => new Date(1000), async sleep() {} };

    // 0. Missing file arg & nonexistent file -> exit 2
    const ioMissingFile = captureIo();
    expect(await runCli(["fix", "--cwd", repo, "--json"], ioMissingFile)).toBe(
      EXIT_CODES.CONFIG_OR_ENV_ERROR,
    );
    const ioNoFile = captureIo();
    expect(await runCli(["fix", "src/nope.ts", "--cwd", repo, "--json"], ioNoFile)).toBe(
      EXIT_CODES.CONFIG_OR_ENV_ERROR,
    );

    // 1. Dirty tree -> exit 2
    const dirtyRunner: ProcessRunner = {
      async run(cmd, args) {
        if (cmd === "git" && args[0] === "status") {
          return { exitCode: 0, stdout: " M src/math.ts\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    const ioDirty = captureIo();
    expect(
      await runCli(["fix", "src/math.ts", "--cwd", repo, "--json"], {
        ...ioDirty,
        runner: dirtyRunner,
        clock: fastClock,
      }),
    ).toBe(EXIT_CODES.CONFIG_OR_ENV_ERROR);

    // 2. Failing baseline tests -> exit 3
    const failTestRunner: ProcessRunner = {
      async run(cmd, args) {
        if (cmd === "git" && args[0] === "status") return { exitCode: 0, stdout: "", stderr: "" };
        if (args.includes("vitest")) return { exitCode: 1, stdout: "", stderr: "fail" };
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    const ioFailTest = captureIo();
    expect(
      await runCli(["fix", "src/math.ts", "--cwd", repo, "--json"], {
        ...ioFailTest,
        runner: failTestRunner,
        clock: fastClock,
      }),
    ).toBe(EXIT_CODES.TARGET_TESTS_FAILING);

    // Helper runner & git for offline-drill success
    let patchApplied = false;
    let resetToBaseCalled = false;
    const fakeGit: GitClient = {
      async headSha() {
        return "base123";
      },
      async checkoutBranch() {},
      async diffNameOnly() {
        return patchApplied ? ["test/math.test.ts"] : [];
      },
      async diffUnifiedZero() {
        return patchApplied
          ? "+++ b/test/math.test.ts\n+test('kills', () => { expect(add(1, 2)).toBe(3); });\n"
          : "";
      },
      async stageFiles() {},
      async commit() {},
      async pushForceWithLease() {},
      async resetHardClean() {},
      async applyPatch() {
        patchApplied = true;
      },
    };

    const strykerRunner: ProcessRunner = {
      async run(cmd, args, opts) {
        if (cmd === "git" && args[0] === "status") return { exitCode: 0, stdout: "", stderr: "" };
        if (cmd === "git" && args[0] === "diff") {
          return { exitCode: 0, stdout: "diff --git a/test/math.test.ts b/test/math.test.ts\n+expect(add(1,2)).toBe(3);\n", stderr: "" };
        }
        if (cmd === "git" && args[0] === "reset") {
          resetToBaseCalled = true;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (args.includes("stryker")) {
          const cwd = opts?.cwd ?? repo;
          mkdirSync(join(cwd, "reports", "mutation"), { recursive: true });
          writeFileSync(
            join(cwd, "reports", "mutation", "mutation.json"),
            JSON.stringify({
              files: {
                "src/math.ts": {
                  mutants: [
                    {
                      mutatorName: "ArithmeticOperator",
                      replacement: "-",
                      status: patchApplied ? "Killed" : "Survived",
                      location: { start: { line: 1, column: 42 }, end: { line: 1, column: 43 } },
                    },
                  ],
                },
              },
            }),
          );
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    // 3. Offline drill -> exit 0, generates .patch, resets working tree because --apply is false
    const ioDrill = captureIo();
    const drillCode = await runCli(
      ["fix", "src/math.ts", "--cwd", repo, "--offline-drill", "--json"],
      { ...ioDrill, runner: strykerRunner, git: fakeGit, clock: fastClock },
    );
    expect(drillCode).toBe(EXIT_CODES.OK);
    const drillJson = JSON.parse(ioDrill.out.join("\n"));
    expect(drillJson.schemaVersion).toBe("1.0");
    expect(drillJson.command).toBe("fix");
    expect(drillJson.applied).toBe(false);
    expect(drillJson.patchPath).toContain("math.patch");
    expect(existsSync(drillJson.patchPath)).toBe(true);
    expect(readFileSync(drillJson.patchPath, "utf8")).toContain("diff --git");
    expect(resetToBaseCalled).toBe(true);
    expect(drillJson.baseline.mutationScore).toBe(0);
    expect(drillJson.after.mutationScore).toBe(100);

    // 4. Budget cap -> exit 5
    patchApplied = false;
    const ioBudget = captureIo();
    expect(
      await runCli(
        ["fix", "src/math.ts", "--cwd", repo, "--max-cost-usd", "0", "--json"],
        { ...ioBudget, runner: strykerRunner, git: fakeGit, clock: fastClock },
      ),
    ).toBe(EXIT_CODES.BUDGET_EXCEEDED);

    // 5. NO_MUTANTS_KILLED -> exit 4
    const ioNoKill = captureIo();
    expect(
      await runCli(
        ["fix", "src/math.ts", "--cwd", repo, "--json"],
        {
          ...ioNoKill,
          runner: strykerRunner,
          git: fakeGit,
          clock: fastClock,
          backend: {
            name: "openai-compat",
            async run() {
              return {
                exitCode: 0,
                stdout: "",
                stderr: "",
                verdict: { status: "gave_up", summary: "equivalent" },
                usage: { inputTokens: 10, outputTokens: 5, estimatedCostUsd: 0.001, backend: "openai-compat" },
              };
            },
          },
        },
      ),
    ).toBe(EXIT_CODES.NO_MUTANTS_KILLED);

    // 6. Provider / 429 exhaustion -> exit 6
    const io429 = captureIo();
    expect(
      await runCli(
        ["fix", "src/math.ts", "--cwd", repo, "--json"],
        {
          ...io429,
          runner: strykerRunner,
          git: fakeGit,
          clock: fastClock,
          backend: {
            name: "openai-compat",
            async run() {
              return { exitCode: 1, stdout: "", stderr: "HTTP 429 rate limit exceeded" };
            },
          },
        },
      ),
    ).toBe(EXIT_CODES.PROVIDER_EXHAUSTED);
  });

  test("shift forwards M3 flags (--open-pr, --gate, --base-branch, --hours, --files, --no-resume, --repeat) and returns exit 7 on prGateFailed", async () => {
    const repo = makeTempDir();
    const io = captureIo();
    const code = await runCli(
      [
        "shift",
        "--cwd",
        repo,
        "--open-pr",
        "--gate",
        "ci",
        "--base-branch",
        "develop",
        "--hours",
        "2",
        "--files",
        "src/a.ts,src/b.ts",
        "--runs-dir",
        "custom-runs",
        "--repeat",
        "--no-resume",
        "--json",
      ],
      {
        ...io,
        async runShift(opts) {
          expect(opts.openPr).toBe(true);
          expect(opts.gate).toBe("ci");
          expect(opts.baseBranch).toBe("develop");
          expect(opts.shiftHours).toBe(2);
          expect(opts.targetFiles).toEqual(["src/a.ts", "src/b.ts"]);
          expect(opts.repeat).toBe(true);
          expect(opts.resume).toBe(false);
          expect(opts.runsDir).toBe(join(repo, "custom-runs"));
          return {
            status: "completed",
            mdPath: join(opts.runsDir, "morning-report.md"),
            htmlPath: join(opts.runsDir, "morning-report.html"),
            prGateFailed: true,
          };
        },
      },
    );
    expect(code).toBe(EXIT_CODES.PR_GATE_FAILED);
    const json = JSON.parse(io.out.join("\n"));
    expect(json.schemaVersion).toBe("1.0");
    expect(json.ok).toBe(false);
    expect(json.prGateFailed).toBe(true);
  });
});
