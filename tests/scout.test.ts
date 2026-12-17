import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { isEligibleSourceFile, listAllSrcFiles, rankFilesByCoverage, runScout } from "../src/scout.js";
import type { SonarClient } from "../src/types.js";

describe("scout", () => {
  test("filters src/*.ts excluding barrels, tests, and .d.ts while keeping punycode.ts", () => {
    expect(isEligibleSourceFile("src/index.ts")).toBe(false);
    expect(isEligibleSourceFile("src/sub/index.ts")).toBe(false);
    expect(isEligibleSourceFile("src/types.d.ts")).toBe(false);
    expect(isEligibleSourceFile("src/foo.test.ts")).toBe(false);
    expect(isEligibleSourceFile("src/foo.spec.ts")).toBe(false);
    expect(isEligibleSourceFile("test/url.test.ts")).toBe(false);
    expect(isEligibleSourceFile("src/punycode.ts")).toBe(true);
  });

  test("lists disk src files, sorts descending by Sonar line_coverage, and propagates API errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-scout-"));
    const repo = join(dir, "repo");
    const runs = join(dir, "runs");
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src", "index.ts"), "export {};\n", "utf8");
    writeFileSync(join(repo, "src", "punycode.ts"), "export const p = 1;\n", "utf8");
    writeFileSync(join(repo, "src", "url.ts"), "export const u = 1;\n", "utf8");
    writeFileSync(join(repo, "src", "parse.ts"), "export const x = 1;\n", "utf8");

    expect(listAllSrcFiles(repo)).toEqual(["src/parse.ts", "src/punycode.ts", "src/url.ts"]);

    const sonar: SonarClient = {
      async getFileLineCoverages() {
        return [
          { file: "src/punycode.ts", lineCoverage: 95.2 },
          { file: "src/url.ts", lineCoverage: 99.1 },
          { file: "src/index.ts", lineCoverage: 0 },
        ];
      },
      async getPrQualityGate() {
        return { status: "OK" };
      },
    };

    const queue = await runScout(repo, runs, "org_ufo", sonar);
    expect(queue).toEqual([
      { file: "src/url.ts", lineCoverage: 99.1 },
      { file: "src/punycode.ts", lineCoverage: 95.2 },
      { file: "src/parse.ts", lineCoverage: 0 },
    ]);

    const failingSonar: SonarClient = {
      async getFileLineCoverages() {
        throw new Error("SonarQube component_tree failed: HTTP 503");
      },
      async getPrQualityGate() {
        return { status: "ERROR" };
      },
    };
    await expect(runScout(repo, runs, "org_ufo", failingSonar)).rejects.toThrow("HTTP 503");

    expect(rankFilesByCoverage(["src/a.ts"], [])).toEqual([{ file: "src/a.ts", lineCoverage: 0 }]);
    rmSync(dir, { recursive: true, force: true });
  });
});
