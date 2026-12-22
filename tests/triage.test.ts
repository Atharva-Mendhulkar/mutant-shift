import { describe, expect, test } from "vitest";
import { deterministicClusters, parseTriageResponse, triageClusters } from "../src/triage.js";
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

  test("parseTriageResponse parses LLM JSON clusters and falls back on malformed output", () => {
    const mutants = [10, 20, 30].map(makeMutant);
    const parsed = parseTriageResponse(
      JSON.stringify([{ indices: [0, 2], brief: "Cluster A" }]),
      "src/url.ts",
      mutants,
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0].mutants).toHaveLength(2);
    expect(parsed[0].brief).toBe("Cluster A");

    const fallback = parseTriageResponse("no json array here", "src/url.ts", mutants);
    expect(fallback).toHaveLength(1);
    expect(fallback[0].mutants).toHaveLength(3);
  });

  test("triageClusters logs triage_fallback and falls back deterministically on LLM 429 error", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { readLedgerEvents } = await import("../src/ledger.js");

    const runsDir = mkdtempSync(join(tmpdir(), "ms-triage-429-"));
    const mutants = [
      { ...makeMutant(30), lane: "tier3_nocoverage" as const },
      { ...makeMutant(10), lane: "tier1_priority" as const },
      { ...makeMutant(20), lane: "tier2_other_survived" as const },
    ];

    const clusters = await triageClusters({
      file: "src/url.ts",
      mutants,
      offlineDrill: false,
      model: "openrouter:recursive/flint-v1.1:free",
      runsDir,
      runtimeRunner: async () => {
        throw new Error("HTTP 429 Too Many Requests");
      },
    });

    expect(clusters).toHaveLength(1);
    expect(clusters[0].mutants.map((m) => m.lane)).toEqual([
      "tier1_priority",
      "tier2_other_survived",
      "tier3_nocoverage",
    ]);
    const events = readLedgerEvents(runsDir);
    expect(events.some((e) => e.type === "triage_fallback")).toBe(true);
    rmSync(runsDir, { recursive: true, force: true });
  });
});
