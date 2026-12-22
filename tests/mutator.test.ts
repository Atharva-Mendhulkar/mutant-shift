import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { buildSanitizedChildEnv } from "../src/adapters.js";
import { computeMutantKey, fileSlug, findStrykerConfig, parseMutationReport, runStrykerForFile } from "../src/mutator.js";
import type { ProcessRunner } from "../src/types.js";

describe("computeMutantKey", () => {
  test("produces deterministic sha256 including start/end line and col", () => {
    const a = computeMutantKey({
      file: "src/url.ts",
      startLine: 112,
      startCol: 12,
      endLine: 112,
      endCol: 47,
      mutatorName: "LogicalOperator",
      replacement: "this.hasProtocol || this.isAbsolute",
    });
    const b = computeMutantKey({
      file: "src/url.ts",
      startLine: 112,
      startCol: 13,
      endLine: 112,
      endCol: 47,
      mutatorName: "LogicalOperator",
      replacement: "this.hasProtocol || this.isAbsolute",
    });
    expect(a).toHaveLength(64);
    expect(a).not.toBe(b);
  });
});

describe("fileSlug", () => {
  test("normalizes src path to branch-safe slug", () => {
    expect(fileSlug("src/structs/types.ts")).toBe("structs-types");
  });
});

describe("parseMutationReport", () => {
  test("separates NoCoverage from Survived and ranks Tier 1 priority mutators first", () => {
    const report = {
      files: {
        "src/url.ts": {
          mutants: [
            {
              mutatorName: "StringLiteral",
              replacement: '""',
              status: "Killed",
              location: { start: { line: 10, column: 1 }, end: { line: 10, column: 5 } },
            },
            {
              mutatorName: "StringLiteral",
              replacement: '""',
              status: "Survived",
              location: { start: { line: 20, column: 1 }, end: { line: 20, column: 5 } },
            },
            {
              mutatorName: "LogicalOperator",
              replacement: "a || b",
              status: "Survived",
              location: { start: { line: 112, column: 12 }, end: { line: 112, column: 47 } },
            },
            {
              mutatorName: "BlockStatement",
              replacement: "{}",
              status: "NoCoverage",
              location: { start: { line: 97, column: 1 }, end: { line: 99, column: 2 } },
            },
          ],
        },
      },
    };

    const parsed = parseMutationReport(report, "src/url.ts");
    expect(parsed.totalMutants).toBe(4);
    expect(parsed.killed).toBe(1);
    expect(parsed.noCoverage).toBe(1);
    expect(parsed.noCoverageMutants).toHaveLength(1);
    expect(parsed.survived).toHaveLength(2);
    expect(parsed.survived[0].lane).toBe("tier1_priority");
    expect(parsed.survived[0].mutatorName).toBe("LogicalOperator");
    expect(parsed.survived[1].lane).toBe("tier2_other_survived");
    expect(parsed.mutationScore).toBe(25);
  });
});

describe("runStrykerForFile", () => {
  test("deletes stale mutation.json, passes per-file incrementalFile, and parses output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-mut-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    const mutDir = join(repo, "reports", "mutation");
    mkdirSync(mutDir, { recursive: true });
    writeFileSync(join(mutDir, "mutation.json"), "stale", "utf8");

    const seenArgs: string[][] = [];
    const runner: ProcessRunner = {
      async run(_cmd, args) {
        seenArgs.push([...args]);
        expect(existsSync(join(mutDir, "mutation.json"))).toBe(false);
        writeFileSync(
          join(mutDir, "mutation.json"),
          JSON.stringify({ files: { "src/url.ts": { mutants: [] } } }),
        );
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    const res = await runStrykerForFile(repo, runs, "src/url.ts", runner);
    expect(res.mutationScore).toBe(100);
    expect(seenArgs[0]).toContain("--incrementalFile");
    expect(seenArgs[0]).toContain("reports/incremental/url.json");

    rmSync(dir, { recursive: true, force: true });
  });

  test("generates ephemeral stryker.config.json when missing and cleans it up", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-ephemeral-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    const mutDir = join(repo, "reports", "mutation");
    mkdirSync(mutDir, { recursive: true });

    let capturedConfig: Record<string, unknown> | undefined;
    let seenArgs: string[] = [];
    const runner: ProcessRunner = {
      async run(_cmd, args) {
        seenArgs = [...args];
        const cfgPath = join(repo, ".mutant-shift", "tmp", "stryker.config.json");
        expect(existsSync(cfgPath)).toBe(true);
        capturedConfig = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
        writeFileSync(
          join(mutDir, "mutation.json"),
          JSON.stringify({ files: { "src/app.ts": { mutants: [] } } }),
        );
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    await runStrykerForFile(repo, runs, "src/app.ts", runner, 300_000, { incremental: true });
    expect(seenArgs).toContain(".mutant-shift/tmp/stryker.config.json");
    expect(seenArgs).toContain(".mutant-shift/cache/app.json");
    expect(capturedConfig?.testRunner).toBe("vitest");
    expect(capturedConfig?.coverageAnalysis).toBe("perTest");
    expect(existsSync(join(repo, ".mutant-shift", "tmp", "stryker.config.json"))).toBe(false);

    rmSync(dir, { recursive: true, force: true });
  });

  test("uses existing stryker.config.* without generating ephemeral config and respects incremental=false", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-existing-cfg-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    const mutDir = join(repo, "reports", "mutation");
    mkdirSync(mutDir, { recursive: true });
    writeFileSync(join(repo, "stryker.config.mjs"), "export default {};\n", "utf8");
    expect(findStrykerConfig(repo)).toBe("stryker.config.mjs");

    let seenArgs: string[] = [];
    const runner: ProcessRunner = {
      async run(_cmd, args) {
        seenArgs = [...args];
        expect(existsSync(join(repo, ".mutant-shift", "tmp", "stryker.config.json"))).toBe(false);
        writeFileSync(
          join(mutDir, "mutation.json"),
          JSON.stringify({ files: { "src/app.ts": { mutants: [] } } }),
        );
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    await runStrykerForFile(repo, runs, "src/app.ts", runner, 300_000, { incremental: false });
    expect(seenArgs).not.toContain(".mutant-shift/tmp/stryker.config.json");
    expect(seenArgs).not.toContain("--incremental");

    rmSync(dir, { recursive: true, force: true });
  });

  test("enforces strict env allowlist on stryker child processes", async () => {
    const sanitized = buildSanitizedChildEnv({
      PATH: "/usr/bin",
      HOME: "/Users/test",
      NODE_ENV: "test",
      CI: "true",
      GITHUB_TOKEN: "ghp_secret",
      SONAR_TOKEN: "sonar_secret",
      OPENAI_API_KEY: "sk-secret",
      AWS_SECRET_ACCESS_KEY: "aws_secret",
    });
    expect(sanitized).toEqual({
      PATH: "/usr/bin",
      HOME: "/Users/test",
      NODE_ENV: "test",
      CI: "true",
    });

    const dir = mkdtempSync(join(tmpdir(), "ms-env-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    const mutDir = join(repo, "reports", "mutation");
    mkdirSync(mutDir, { recursive: true });
    process.env.GITHUB_TOKEN = "gh-leak";
    process.env.SONAR_TOKEN = "sonar-leak";
    process.env.TEST_API_KEY = "api-leak";

    let seenEnv: Record<string, string | undefined> | undefined;
    const runner: ProcessRunner = {
      async run(_cmd, _args, opts) {
        seenEnv = opts?.env;
        writeFileSync(
          join(mutDir, "mutation.json"),
          JSON.stringify({ files: { "src/app.ts": { mutants: [] } } }),
        );
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    try {
      await runStrykerForFile(repo, runs, "src/app.ts", runner);
      expect(seenEnv?.GITHUB_TOKEN).toBeUndefined();
      expect(seenEnv?.SONAR_TOKEN).toBeUndefined();
      expect(seenEnv?.TEST_API_KEY).toBeUndefined();
      expect(seenEnv?.PATH).toBe(process.env.PATH);
    } finally {
      delete process.env.GITHUB_TOKEN;
      delete process.env.SONAR_TOKEN;
      delete process.env.TEST_API_KEY;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
