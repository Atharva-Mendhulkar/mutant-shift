import { describe, expect, test } from "vitest";
import { deterministicClusters, triageClusters } from "../src/triage.js";
import type { MutantRecord } from "../src/types.js";

function makeMutant(line: number): MutantRecord {
  return {
    key: `key-${line}`,
    file: "src/url.ts",
    startLine: line,
    startCol: 1,
    endLine: line,
    endCol: 10,
    mutatorName: "ConditionalExpression",
    replacement: "true",
    status: "Survived",
    lane: "tier1_priority",
  };
}

describe("triage", () => {
  test("groups mutants into clusters of at most 3-4 without API keys", async () => {
    const mutants = [10, 20, 30, 40, 50].map(makeMutant);
    const clusters = await triageClusters({
      file: "src/url.ts",
      mutants,
      offlineDrill: false,
      model: undefined,
    });

    expect(clusters).toHaveLength(2);
    expect(clusters[0].mutants.length).toBeLessThanOrEqual(4);
    expect(clusters[1].mutants.length).toBeLessThanOrEqual(4);
    expect(clusters[0].brief).toContain("src/url.ts");
  });

  test("deterministicClusters returns empty array for empty input", () => {
    expect(deterministicClusters("src/url.ts", [])).toEqual([]);
  });
});
