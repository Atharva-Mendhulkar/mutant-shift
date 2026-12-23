import { useMemo, useState } from "react";
import skillMd from "../data/SKILL.md?raw";

type TabId = "cli" | "action" | "skill";

const REPO_URL = "https://github.com/Atharva-Mendhulkar/mutant-shift";
const MARKETPLACE_URL = "https://github.com/marketplace/actions/mutant-shift";

export default function InstallHub() {
  const [tab, setTab] = useState<TabId>("cli");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [gate, setGate] = useState<"none" | "ci" | "sonar">("none");
  const [hours, setHours] = useState("1.5");
  const [maxCostUsd, setMaxCostUsd] = useState("2.00");

  function copyText(id: string, text: string) {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
  }

  const workflowYaml = useMemo(() => {
    const tokenLine =
      gate === "none"
        ? "github-token: ${{ secrets.GITHUB_TOKEN }}"
        : "github-token: ${{ steps.app-token.outputs.token }} # App token or PAT required";
    const sonarBlock =
      gate === "sonar"
        ? `\n          sonar-token: \${{ secrets.SONAR_TOKEN }}\n          sonar-project-key: \${{ vars.SONAR_PROJECT_KEY }}`
        : "";

    return `name: Mutant Shift Nightly
on:
  schedule:
    - cron: "0 2 * * *"
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write
  checks: read

jobs:
  harden-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: Atharva-Mendhulkar/mutant-shift@v1
        with:
          hours: "${hours}"
          max-files: "5"
          max-cost-usd: "${maxCostUsd}"
          model: "openai/gpt-4.1-mini"
          llm-api-key: \${{ secrets.OPENROUTER_API_KEY }}
          open-pr: "true"
          gate: "${gate}"
          ${tokenLine}${sonarBlock}`;
  }, [gate, hours, maxCostUsd]);

  function downloadFile(filename: string, content: string) {
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  const cliCommands = [
    { id: "doctor", label: "doctor", cmd: "node dist/cli.js doctor --cwd . --json" },
    { id: "scan", label: "scan", cmd: "node dist/cli.js scan src/query.ts --cwd ." },
    {
      id: "fix",
      label: "fix",
      cmd: "OPENROUTER_API_KEY=... node dist/cli.js fix src/query.ts --max-cost-usd 0.50",
    },
    {
      id: "shift",
      label: "shift",
      cmd: "node dist/cli.js shift --hours 2 --max-files 5 --max-cost-usd 2.00",
    },
  ];

  const skillCurl = `mkdir -p ~/.agents/skills/mutant-shift && curl -fsSL https://raw.githubusercontent.com/Atharva-Mendhulkar/mutant-shift/main/skills/mutant-shift/SKILL.md -o ~/.agents/skills/mutant-shift/SKILL.md`;

  return (
    <section id="get-it" className="mx-auto max-w-6xl px-5 py-20 sm:px-8 sm:py-28">
      <div className="mb-10 max-w-2xl">
        <p className="text-xs uppercase tracking-[0.2em] text-[#A1A1A6]">Get It</p>
        <h2 className="mt-3 text-3xl font-semibold tracking-tight text-[#F5F5F7] sm:text-5xl">
          One command, CI action, or agent skill.
        </h2>
      </div>

      <div className="mb-6 flex flex-wrap gap-2" role="tablist" aria-label="Install options">
        {(
          [
            { id: "cli", label: "CLI" },
            { id: "action", label: "GitHub Action" },
            { id: "skill", label: "Agent Skill" },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            role="tab"
            type="button"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={`focus-ring rounded-full px-5 py-2 text-sm font-medium transition ${
              tab === item.id
                ? "bg-[#F5F5F7] text-[#050505]"
                : "glass-card text-[#F5F5F7] hover:bg-white/10"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="glass-card p-5 sm:p-8">
        {tab === "cli" && (
          <div className="space-y-4">
            <p className="text-sm text-[#A1A1A6]">
              Clone and build locally (<code className="font-mono text-[#F5F5F7]">npm run build</code>
              ) or run the Judge Pull-the-Plug Drill:{" "}
              <code className="font-mono text-[#F5F5F7]">npm run demo:crash-test</code>.
            </p>
            <div className="grid gap-3">
              {cliCommands.map((item) => (
                <div
                  key={item.id}
                  className="code-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <span className="mr-3 text-xs uppercase tracking-wider text-[#A1A1A6]">
                      {item.label}
                    </span>
                    <code className="break-all text-xs text-[#F5F5F7] sm:text-sm">{item.cmd}</code>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText(item.id, item.cmd)}
                    className="focus-ring rounded-full border border-white/20 px-3 py-1 text-xs text-[#F5F5F7] hover:bg-white/10"
                  >
                    {copiedId === item.id ? "Copied" : "Copy"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "action" && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-[#A1A1A6]">
              <span>
                Available on GitHub Marketplace as{" "}
                <code className="font-mono text-[#F5F5F7]">Atharva-Mendhulkar/mutant-shift@v1</code>.
              </span>
              <a
                href={MARKETPLACE_URL}
                target="_blank"
                rel="noreferrer"
                className="focus-ring underline decoration-white/30 underline-offset-4 hover:text-white"
              >
                GitHub Marketplace ↗
              </a>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <label className="block text-xs text-[#A1A1A6]">
                Promotion Gate
                <select
                  value={gate}
                  onChange={(e) => setGate(e.target.value as "none" | "ci" | "sonar")}
                  className="focus-ring mt-1.5 w-full rounded-xl border border-white/15 bg-[#0d0d0f] px-3 py-2 text-sm text-[#F5F5F7]"
                >
                  <option value="none">none (Draft PRs only)</option>
                  <option value="ci">ci (GitHub check runs)</option>
                  <option value="sonar">sonar (SonarQube Cloud)</option>
                </select>
              </label>
              <label className="block text-xs text-[#A1A1A6]">
                Max Hours
                <input
                  type="text"
                  value={hours}
                  onChange={(e) => setHours(e.target.value)}
                  className="focus-ring mt-1.5 w-full rounded-xl border border-white/15 bg-[#0d0d0f] px-3 py-2 text-sm text-[#F5F5F7]"
                />
              </label>
              <label className="block text-xs text-[#A1A1A6]">
                Max Cost (USD)
                <input
                  type="text"
                  value={maxCostUsd}
                  onChange={(e) => setMaxCostUsd(e.target.value)}
                  className="focus-ring mt-1.5 w-full rounded-xl border border-white/15 bg-[#0d0d0f] px-3 py-2 text-sm text-[#F5F5F7]"
                />
              </label>
            </div>

            {gate !== "none" && (
              <div className="status-survived rounded-2xl p-3.5 text-xs text-[#F5F5F7]">
                Warning: PRs opened with the default <code className="font-mono">GITHUB_TOKEN</code>{" "}
                do not trigger CI or SonarQube workflows. A GitHub App installation token or
                fine-grained PAT is required when <code className="font-mono">gate: {gate}</code>.
              </div>
            )}

            <pre className="code-panel overflow-x-auto p-4 text-xs leading-relaxed text-[#F5F5F7]">
              {workflowYaml}
            </pre>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => copyText("yaml", workflowYaml)}
                className="focus-ring rounded-full bg-[#F5F5F7] px-5 py-2 text-xs font-semibold text-[#050505]"
              >
                {copiedId === "yaml" ? "Copied YAML" : "Copy YAML"}
              </button>
              <button
                type="button"
                onClick={() => downloadFile("mutant-shift.yml", workflowYaml)}
                className="focus-ring rounded-full border border-white/20 px-5 py-2 text-xs font-medium text-[#F5F5F7] hover:bg-white/10"
              >
                Download mutant-shift.yml
              </button>
              <a
                href={MARKETPLACE_URL}
                target="_blank"
                rel="noreferrer"
                className="focus-ring rounded-full border border-white/20 px-5 py-2 text-xs font-medium text-[#F5F5F7] hover:bg-white/10"
              >
                View on Marketplace ↗
              </a>
            </div>
          </div>
        )}

        {tab === "skill" && (
          <div className="space-y-4">
            <p className="text-sm text-[#A1A1A6]">
              Works with Claude Code, Codex, Gemini CLI, and Cursor (
              <a
                href={`${REPO_URL}/blob/main/.cursor/rules/mutant-shift.mdc`}
                target="_blank"
                rel="noreferrer"
                className="focus-ring underline decoration-white/30 underline-offset-4 hover:text-white"
              >
                .cursor/rules/mutant-shift.mdc ↗
              </a>
              ).
            </p>

            <div className="code-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <code className="min-w-0 flex-1 break-all text-xs text-[#F5F5F7]">{skillCurl}</code>
              <button
                type="button"
                onClick={() => copyText("curl", skillCurl)}
                className="focus-ring rounded-full border border-white/20 px-3 py-1 text-xs text-[#F5F5F7] hover:bg-white/10"
              >
                {copiedId === "curl" ? "Copied" : "Copy"}
              </button>
            </div>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => downloadFile("SKILL.md", skillMd)}
                className="focus-ring rounded-full bg-[#F5F5F7] px-5 py-2 text-xs font-semibold text-[#050505]"
              >
                Download SKILL.md
              </button>
              <a
                href={`${REPO_URL}/blob/main/skills/mutant-shift/SKILL.md`}
                target="_blank"
                rel="noreferrer"
                className="focus-ring rounded-full border border-white/20 px-5 py-2 text-xs font-medium text-[#F5F5F7] hover:bg-white/10"
              >
                View on GitHub ↗
              </a>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
