import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { isTestFilePath, runDiffGuardAndProof, validateDiffText } from "../src/guard.js";
import type { GitClient, MutantRecord, ProcessRunner } from "../src/types.js";

describe("isTestFilePath", () => {
  test("accepts test/, tests/, *.test.ts, and *.spec.ts", () => {
    expect(isTestFilePath("test/url.test.ts")).toBe(true);
    expect(isTestFilePath("tests/guard.test.ts")).toBe(true);
    expect(isTestFilePath("src/foo.spec.ts")).toBe(true);
  });

  test("rejects production source files", () => {
    expect(isTestFilePath("src/url.ts")).toBe(false);
    expect(isTestFilePath("package.json")).toBe(false);
  });
});

describe("validateDiffText", () => {
  test("rejects empty diff and non-test modifications", () => {
    expect(validateDiffText([], "")).toEqual({
      ok: false,
      reason: "empty diff",
      changedTestFiles: [],
    });

    const prod = validateDiffText(["src/url.ts"], "+export const x = 1;");
    expect(prod.ok).toBe(false);
    expect(prod.reason).toContain("non-test file modified");
  });

  test("rejects anti-cheat patterns (.skip, .only, .todo, NOSONAR, snapshots)", () => {
    const cases = [
      "+test.skip('x', () => { expect(1).toBe(1); });",
      "+it.only('x', () => { expect(1).toBe(1); });",
      "+test.todo('x');",
      "+// NOSONAR\n+expect(1).toBe(1);",
      "+expect(res).toMatchSnapshot();",
      "+expect(res).toMatchInlineSnapshot();",
    ];
    for (const diff of cases) {
      const res = validateDiffText(["test/url.test.ts"], diff);
      expect(res.ok).toBe(false);
      expect(res.reason).toContain("forbidden pattern");
    }
  });

  test("rejects zero expect() calls and weak-only matchers", () => {
    const noExpect = validateDiffText(["test/url.test.ts"], "+const x = 1;");
    expect(noExpect.ok).toBe(false);
    expect(noExpect.reason).toContain("zero expect(");

    const weakOnly = validateDiffText(
      ["test/url.test.ts"],
      "+expect(res).toBeDefined();\n+expect(res.id).toBeTruthy();\n+expect(res.name).not.toBeNull();",
    );
    expect(weakOnly.ok).toBe(false);
    expect(weakOnly.reason).toContain("weak presence matchers");
  });

  test("accepts strong assertions in test files", () => {
    const diff = [
      "+++ b/test/url.test.ts",
      "+test('renders mailto href', () => {",
      "+  const u = new $URL('mailto:a@b.com');",
      "+  expect(u.href).toBe('mailto:a@b.com');",
      "+});",
    ].join("\n");
    expect(validateDiffText(["test/url.test.ts"], diff)).toEqual({
      ok: true,
      changedTestFiles: ["test/url.test.ts"],
    });
  });

  test("ignores .mutant-shift-tmp/ artifacts while still rejecting production edits", () => {
    const diff = "+expect(1).toBe(1);";
    expect(
      validateDiffText(["test/url.test.ts", ".mutant-shift-tmp/verdict-0c86a5ad60.json"], diff),
    ).toEqual({
      ok: true,
      changedTestFiles: ["test/url.test.ts"],
    });

    const prod = validateDiffText(
      ["src/utils.ts", ".mutant-shift-tmp/verdict-0c86a5ad60.json"],
      diff,
    );
    expect(prod.ok).toBe(false);
    expect(prod.reason).toBe("non-test file modified: src/utils.ts");

    const onlyTmp = validateDiffText([".mutant-shift-tmp/verdict-0c86a5ad60.json"], diff);
    expect(onlyTmp).toEqual({ ok: false, reason: "empty diff", changedTestFiles: [] });
  });

  test("rejects prompt-injection network/process calls unless already in existingTestContent", () => {
    const cases = [
      "+import { execSync } from 'node:child_process';\n+expect(1).toBe(1);",
      "+await fetch('https://evil.example.com');\n+expect(1).toBe(1);",
      "+http.request('https://evil.example.com');\n+expect(1).toBe(1);",
    ];
    for (const diff of cases) {
      const res = validateDiffText(["test/url.test.ts"], diff);
      expect(res.ok).toBe(false);
      expect(res.reason).toContain("forbidden pattern");
    }

    const allowedWithContext = validateDiffText(
      ["test/url.test.ts"],
      "+await fetch('https://localhost/test');\n+expect(1).toBe(1);",
      "import { vi } from 'vitest';\n// existing fetch('https://localhost/init')",
    );
    expect(allowedWithContext.ok).toBe(true);
  });
});

describe("runDiffGuardAndProof", () => {
  test("rejects vitest flake failure and verifies Stryker Survived -> Killed proof", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-guard-proof-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(join(repo, "reports", "mutation"), { recursive: true });

    const git: GitClient = {
      async headSha() {
        return "s1";
      },
      async checkoutBranch() {},
      async diffNameOnly() {
        return ["test/url.test.ts"];
      },
      async diffUnifiedZero() {
        return "+++ b/test/url.test.ts\n+expect(1).toBe(1);";
      },
      async stageFiles() {},
      async commit() {},
      async pushForceWithLease() {},
      async resetHardClean() {},
      async applyPatch() {},
    };

    const targetMutant: MutantRecord = {
      key: "c6f3",
      file: "src/url.ts",
      startLine: 1,
      startCol: 1,
      endLine: 1,
      endCol: 5,
      mutatorName: "LogicalOperator",
      replacement: "a || b",
      status: "Survived",
      lane: "tier1_priority",
    };

    const flakeRunner: ProcessRunner = {
      async run() {
        return { exitCode: 1, stdout: "", stderr: "flaked" };
      },
    };
    const flaked = await runDiffGuardAndProof({
      targetRepoDir: repo,
      runsDir: runs,
      targetFile: "src/url.ts",
      targetMutants: [targetMutant],
      git,
      runner: flakeRunner,
    });
    expect(flaked.ok).toBe(false);
    expect(flaked.reason).toContain("anti-flake");

    const killRunner: ProcessRunner = {
      async run(_cmd, args) {
        if (args.includes("stryker")) {
          writeFileSync(
            join(repo, "reports", "mutation", "mutation.json"),
            JSON.stringify({
              files: {
                "src/url.ts": {
                  mutants: [
                    {
                      mutatorName: "LogicalOperator",
                      replacement: "a || b",
                      status: "Killed",
                      location: { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } },
                    },
                  ],
                },
              },
            }),
          );
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    const killed = await runDiffGuardAndProof({
      targetRepoDir: repo,
      runsDir: runs,
      targetFile: "src/url.ts",
      targetMutants: [targetMutant],
      git,
      runner: killRunner,
    });
    expect(killed.ok).toBe(true);
    expect(killed.killedKeys).toEqual(["c6f3"]);

    rmSync(dir, { recursive: true, force: true });
  });
});
