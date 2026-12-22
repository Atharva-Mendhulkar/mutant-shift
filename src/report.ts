import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readLedgerEvents } from "./ledger.js";
import type { LedgerEvent } from "./types.js";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface SpendBreakdownEntry {
  readonly backend: string;
  readonly model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

interface ReportSummary {
  readonly baselines: readonly LedgerEvent[];
  readonly outcomes: readonly LedgerEvent[];
  readonly guardRejections: readonly LedgerEvent[];
  readonly crashes: readonly LedgerEvent[];
  readonly prs: readonly LedgerEvent[];
  readonly spendUsd: number;
  readonly spendBreakdown: readonly SpendBreakdownEntry[];
  readonly totalNoCoverage: number;
  readonly totalKilled: number;
}

function summarizeEvents(events: readonly LedgerEvent[]): ReportSummary {
  const baselines = events.filter((e) => e.type === "stryker_baseline");
  const outcomes = events.filter((e) => e.type === "cluster_outcome");
  const guardRejections = events.filter((e) => e.type === "guard_rejected");
  const crashes = events.filter((e) => e.type === "crash_reconciled");
  const prs = events.filter((e) => e.type === "pr_promoted" || e.type === "pr_gate_failed");

  let spendUsd = 0;
  const breakdownMap = new Map<string, SpendBreakdownEntry>();
  for (const ev of events) {
    if (ev.type !== "spend") continue;
    const cost =
      typeof ev.data.estimatedCostUsd === "number"
        ? ev.data.estimatedCostUsd
        : typeof ev.data.usd === "number"
          ? ev.data.usd
          : 0;
    spendUsd += cost;
    const backend = String(ev.data.backend ?? ev.data.provider ?? "unknown");
    const model = String(ev.data.model ?? "unknown");
    const key = `${backend}::${model}`;
    const existing = breakdownMap.get(key) ?? {
      backend,
      model,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    };
    existing.inputTokens += typeof ev.data.inputTokens === "number" ? ev.data.inputTokens : 0;
    existing.outputTokens += typeof ev.data.outputTokens === "number" ? ev.data.outputTokens : 0;
    existing.estimatedCostUsd += cost;
    breakdownMap.set(key, existing);
  }

  let totalNoCoverage = 0;
  for (const b of baselines) {
    if (typeof b.data.noCoverage === "number") {
      totalNoCoverage += b.data.noCoverage;
    }
  }

  let totalKilled = 0;
  for (const o of outcomes) {
    if (o.data.outcome === "KILLED" && Array.isArray(o.data.killedKeys)) {
      totalKilled += o.data.killedKeys.length;
    }
  }

  return {
    baselines,
    outcomes,
    guardRejections,
    crashes,
    prs,
    spendUsd,
    spendBreakdown: [...breakdownMap.values()],
    totalNoCoverage,
    totalKilled,
  };
}

export function generateMorningReport(runsDir: string): {
  readonly mdPath: string;
  readonly htmlPath: string;
} {
  const events = readLedgerEvents(runsDir);
  const s = summarizeEvents(events);
  const suspectedBugs = s.outcomes.filter((e) => e.data.outcome === "SUSPECTED_BUG");

  const mdLines = [
    `# Mutant Shift — Morning Report`,
    ``,
    `- **Mutants Killed (Empirical Stryker Proof):** ${s.totalKilled}`,
    `- **NoCoverage Mutants (Tracked Separately, Tier 3):** ${s.totalNoCoverage}`,
    `- **Crash Recoveries Reconciled:** ${s.crashes.length}`,
    `- **Guard Rejections:** ${s.guardRejections.length}`,
    `- **Suspected Production Bugs (Human Review):** ${suspectedBugs.length}`,
    `- **Total API Spend:** $${s.spendUsd.toFixed(4)}`,
    ``,
    `## File Mutation Baselines`,
    `| File | Total | Killed | Survived | NoCoverage | Mutation Score |`,
    `|---|---:|---:|---:|---:|---:|`,
    ...s.baselines.map(
      (b) =>
        `| ${String(b.data.file)} | ${String(b.data.totalMutants)} | ${String(b.data.killed)} | ${String(b.data.survivedCount)} | ${String(b.data.noCoverage)} | ${String(b.data.mutationScore)}% |`,
    ),
    ``,
    `## Token & Cost Breakdown`,
    ...(s.spendBreakdown.length === 0
      ? [`_No spend recorded._`]
      : [
          `| Backend | Model | Input Tokens | Output Tokens | Estimated Cost |`,
          `|---|---|---:|---:|---:|`,
          ...s.spendBreakdown.map(
            (row) =>
              `| ${row.backend} | ${row.model} | ${row.inputTokens} | ${row.outputTokens} | $${row.estimatedCostUsd.toFixed(4)} |`,
          ),
        ]),
    ``,
    `## Pull Requests`,
    ...(s.prs.length === 0
      ? [`_No PRs published in this run._`]
      : s.prs.map(
          (p) =>
            `- PR #${String(p.data.prNumber)} (${String(p.data.file)}): Gate=${String(p.data.gateStatus)}, Promoted=${String(p.data.promoted)} — ${String(p.data.url)}`,
        )),
    ``,
    `## Suspected Production Bugs (Human Review)`,
    ...(suspectedBugs.length === 0
      ? [`_None._`]
      : suspectedBugs.map(
          (b) => `- \`${String(b.data.file)}\`: ${String(b.data.summary ?? "")}`,
        )),
    ``,
    `## Rejected Anti-Cheat Diffs`,
    ...(s.guardRejections.length === 0
      ? [`_None._`]
      : s.guardRejections.map(
          (g) => `- \`${String(g.data.file)}\`: ${String(g.data.reason ?? "")}`,
        )),
    ``,
    `## Crash & Recovery Log`,
    ...(s.crashes.length === 0
      ? [`_None._`]
      : s.crashes.map(
          (c) =>
            `- ${c.ts}: killedPGIDs=${JSON.stringify(c.data.killedPgids ?? [])}, cleanedTmp=${String(c.data.cleanedTmp)}`,
        )),
  ];

  const md = `${mdLines.join("\n")}\n`;
  const mdPath = join(runsDir, "morning-report.md");
  writeFileSync(mdPath, md, "utf8");

  const html = [
    `<!doctype html>`,
    `<html lang="en"><head><meta charset="utf-8"><title>Mutant Shift Morning Report</title>`,
    `<style>body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;line-height:1.5}pre{background:#f4f4f5;padding:1rem;overflow:auto}</style>`,
    `</head><body><pre>${escapeHtml(md)}</pre></body></html>`,
  ].join("\n");
  const htmlPath = join(runsDir, "morning-report.html");
  writeFileSync(htmlPath, html, "utf8");

  return { mdPath, htmlPath };
}
