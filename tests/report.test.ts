import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { appendLedgerEvent } from "../src/ledger.js";
import { generateMorningReport } from "../src/report.js";

describe("report", () => {
  test("renders md and html from ledger JSONL separating Survived from NoCoverage and escaping HTML", () => {
    const runs = mkdtempSync(join(tmpdir(), "ms-rep-"));

    appendLedgerEvent(runs, {
      type: "stryker_baseline",
      data: {
        file: "src/url.ts",
        totalMutants: 90,
        killed: 68,
        survivedCount: 8,
        noCoverage: 14,
        mutationScore: 75.56,
      },
    });
    appendLedgerEvent(runs, {
      type: "cluster_outcome",
      data: { file: "src/url.ts", outcome: "KILLED", killedKeys: ["k1", "k2"] },
    });
    appendLedgerEvent(runs, {
      type: "cluster_outcome",
      data: { file: "src/parse.ts", outcome: "SUSPECTED_BUG", summary: "XSS <script>alert(1)</script>" },
    });
    appendLedgerEvent(runs, {
      type: "guard_rejected",
      data: { file: "src/query.ts", reason: "forbidden pattern: .skip" },
    });
    appendLedgerEvent(runs, {
      type: "crash_reconciled",
      data: { killedPgids: [1234], cleanedTmp: true },
    });
    appendLedgerEvent(runs, {
      type: "spend",
      data: {
        usd: 0.125,
        provider: "openai-compat",
        backend: "openai-compat",
        model: "gpt-4o-mini",
        inputTokens: 1200,
        outputTokens: 300,
        estimatedCostUsd: 0.125,
      },
    });
    appendLedgerEvent(runs, {
      type: "pr_promoted",
      data: { file: "src/url.ts", prNumber: 5, gateStatus: "OK", promoted: true, url: "https://github.com/org/ufo/pull/5" },
    });

    const { mdPath, htmlPath } = generateMorningReport(runs);
    const md = readFileSync(mdPath, "utf8");
    const html = readFileSync(htmlPath, "utf8");

    expect(md).toContain("Mutants Killed (Empirical Stryker Proof):** 2");
    expect(md).toContain("NoCoverage Mutants (Tracked Separately, Tier 3):** 14");
    expect(md).toContain("Crash Recoveries Reconciled:** 1");
    expect(md).toContain("Guard Rejections:** 1");
    expect(md).toContain("Suspected Production Bugs (Human Review):** 1");
    expect(md).toContain("Total API Spend:** $0.1250");
    expect(md).toContain("## Token & Cost Breakdown");
    expect(md).toContain("| openai-compat | gpt-4o-mini | 1200 | 300 | $0.1250 |");
    expect(md).toContain("PR #5");

    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    rmSync(runs, { recursive: true, force: true });
  });
});
