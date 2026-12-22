# Mutant Shift

Overnight mutation-testing agent crew and CLI built on **Omega** (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`), **StrykerJS**, **Vitest**, **SonarQube Cloud**, **Tirion** (with automatic local **Ollama** failover), and **GitHub CLI**.

## Quickstart (CLI v1.0)

```bash
# 1. Verify environment, Vitest config (including zero-config), and baseline tests
npx mutant-shift doctor --json

# 2. Scan for surviving mutants (100% LLM-free, zero Stryker config required)
npx mutant-shift scan src/query.ts --json

# 3. Kill surviving mutants in a single file (emits verified .patch by default; add --apply to keep edits)
npx mutant-shift fix src/query.ts --model gpt-4o-mini --max-cost-usd 1.00 --json

# 4. Run an unattended overnight shift with optional PR creation
npx mutant-shift shift --hours 4 --max-cost-usd 2.00 --open-pr --gate ci --json

# 5. Render Morning Report (Markdown + HTML)
npx mutant-shift report --json
```

## GitHub Action

```yaml
name: Mutant Shift
on:
  schedule:
    - cron: "0 2 * * *"
  workflow_dispatch:

jobs:
  mutant-shift:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: ./ # or Atharva-Mendhulkar/mutant-shift@v1
        with:
          hours: "2"
          max-cost-usd: "1.00"
          backend: "openai-compat"
          model: "gpt-4o-mini"
          llm-api-key: ${{ secrets.LLM_API_KEY }}
          open-pr: "true"
          gate: "ci"
          github-token: ${{ secrets.PAT_GITHUB_TOKEN }}
```

## Tested Models

| Provider / Backend | Model | Cost / Shift | Notes |
|---|---|---|---|
| **OpenRouter (`:free`) via Tirion** | `nvidia/nemotron-3-ultra-550b-a55b:free` | `$0.0000` | Primary overnight model; auto-failover on daily 429 |
| **Local Ollama via Tirion** | `ollama:qwen3.5:9b` | `$0.0000` | Sticky local fallback on OpenRouter 429 exhaustion |
| **OpenAI-compatible (`openai-compat`)** | `gpt-4o-mini` / any `/chat/completions` | Metered (`--max-cost-usd`) | Built-in Node `fetch`, `<untrusted_repository_code>` framing, zero shell tools |

## 6-Hour Unattended Shift Results (`$0.0000` Spend)

- **Window:** `2026-12-22 10:49:37 IST` → `16:50:28 IST` (`21,651.1 s` / `6h 00m 51s`, `67` ledger events in [`runs/shift-log.jsonl`](runs/shift-log.jsonl))
- **Total API Spend:** **`$0.0000`** (OpenRouter `:free` primary → automatic `provider_fallback` to local `ollama:qwen3.5:9b` on daily 429 exhaustion)
- **Verified Pull Requests on `Atharva-Mendhulkar/ufo` (SonarQube Quality Gate `OK`, promoted from Draft):**
  - **PR #1 (`src/query.ts`):** `85.9%` → **`96.15%`** mutation score (`+7` mutants killed, `3/3` clusters) — https://github.com/Atharva-Mendhulkar/ufo/pull/1
  - **PR #2 (`src/parse.ts`):** `86.0%` → **`88.67%`** mutation score (`+2` mutants killed, **MERGED**) — https://github.com/Atharva-Mendhulkar/ufo/pull/2
- **6-Hour Shift Summary ([`runs/morning-report.md`](runs/morning-report.md)):** `6` files scouted, `1` crash recovery reconciled, `4` `rate_limit_backoff` retries, `1` sticky `provider_fallback` (`ollama:qwen3.5:9b`), `5` `GUARD_REJECTED` anti-cheat diffs caught (`zero expect(`, `.mutant-shift-tmp/` leak).
- **SonarQube Cloud Dashboard (`mutant-shift`):** https://sonarcloud.io/project/overview?id=Atharva-Mendhulkar_mutant-shift

## Judge Local Pull-the-Plug Drill (Zero LLM/Sonar/GitHub Tokens)

> **Note:** Strictly for local kill-and-resume verification using live Omega `FileWorkflowRunStore` checkpointing, crash reconciliation, and StrykerJS against `unjs/ufo` pinned at `f06c800d0c59f2a4a1b9ba65eb6cb61a84419be6` with `fixtures/ufo-url-patch.diff`.

```bash
npm run demo:crash-test -- --target ../night-shift-benchmark/ufo-fork
```

Press `Ctrl+C` or `kill -9` mid-run, then re-run the same command to observe `src/reconciler.ts` + Omega `FileWorkflowRunStore` recovery.

## Architecture

1. **Repo Discovery (`src/discovery.ts`)** — Auto-detects package manager (`pnpm`/`yarn`/`npm`/`bun`), Vitest config (including zero-config `package.json`), monorepo workspaces, and TS/JS source files.
2. **Crash Reconciler (`src/reconciler.ts`)** — Tracks `{ pid, pgid, startTime, cmdline }` in `runs/active-pids.json`, verifies start time + cmdline against PID reuse before `SIGKILL`ing orphaned process groups, deletes `.stryker-tmp`, and resets the target checkout before Omega resumes.
3. **SonarQube Scout (`src/scout.ts`)** — Queries `api/measures/component_tree` once, ranks all eligible `src/*.ts` files (including `src/punycode.ts`), and excludes barrels/`*.d.ts`/tests.
4. **StrykerJS Mutator (`src/mutator.ts`)** — Runs Stryker file-by-file with zero-config ephemeral `.mutant-shift/tmp/stryker.config.json`, per-file incremental cache, strict child env allowlist, and Tier 1/2/3 mutant classification.
5. **Omega Triage & Fixer (`src/triage.ts`, `src/fixer.ts`)** — Groups 2–4 mutants into clusters, runs `TirionFixerBackend` or `OpenAiCompatFixerBackend`, enforces budget/token ceilings, and records `KILLED` / `SUSPECTED_EQUIVALENT` / `SUSPECTED_BUG` / `GUARD_REJECTED` / `INFRA_ERROR`.
6. **Deterministic Diff Guard (`src/guard.ts`)** — Rejects production edits, `.skip`/`.only`/`.todo`, `NOSONAR`, snapshots, zero `expect(`, weak-only matchers, and newly introduced `child_process`/`fetch(`/ `http.request` calls; runs `vitest run` twice and re-runs Stryker to prove `Survived -> Killed`.
7. **Gatekeeper & Morning Report (`src/gatekeeper.ts`, `src/report.ts`)** — Pushes once per file (`mutant-shift/<file-slug>`), supports `none` / `ci` / `sonar` PR gates, and renders `morning-report.md` + `morning-report.html` with token & cost breakdown.

## Setup

- Node.js `>=22.18.0`
- See [SECURITY.md](SECURITY.md) for the threat model, secret redaction, and data privacy policy.

```bash
npm install
npm run typecheck
npm run build
npm run test:coverage
```
