# Mutant Shift

Overnight mutation-testing agent crew built on **Omega** (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`), **StrykerJS**, **SonarQube Cloud**, **Tirion** (with automatic local **Ollama** failover), and **GitHub CLI**.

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

1. **Crash Reconciler (`src/reconciler.ts`)** — Tracks `{ pid, pgid, startTime, cmdline }` in `runs/active-pids.json`, verifies start time + cmdline against PID reuse before `SIGKILL`ing orphaned process groups, deletes `.stryker-tmp`, and resets the target checkout before Omega resumes.
2. **SonarQube Scout (`src/scout.ts`)** — Queries `api/measures/component_tree` once, ranks all eligible `src/*.ts` files (including `src/punycode.ts`), and excludes barrels/`*.d.ts`/tests.
3. **StrykerJS Mutator (`src/mutator.ts`)** — Runs Stryker file-by-file with per-file `--incrementalFile`, removes stale `mutation.json` before each run, computes collision-free `sha256(file:startLine:startCol:endLine:endCol:mutatorName:replacement)`, and separates **Tier 1** (4 priority mutators), **Tier 2** (other `Survived`), and **Tier 3** (`NoCoverage`).
4. **Omega Triage & Tirion Fixer (`src/triage.ts`, `src/fixer.ts`)** — Groups 2–4 mutants into clusters, runs headless Tirion via Omega's `CommandSubagentRunner` + `LocalSandbox` with an external 5-minute timeout, and enforces clean outcome taxonomy (`KILLED`, `SUSPECTED_EQUIVALENT` 1-strike in `FileMemoryStore`, `SUSPECTED_BUG` human-review lane, `GUARD_REJECTED`, and `INFRA_ERROR` retry without blacklisting).
5. **Deterministic Diff Guard (`src/guard.ts`)** — Rejects production edits, `.skip`/`.only`/`.todo`, `NOSONAR`, snapshots, zero `expect(`, and weak-only matchers; runs `vitest run` twice and re-runs Stryker to prove `Survived -> Killed`.
6. **Gatekeeper & Morning Report (`src/gatekeeper.ts`, `src/report.ts`)** — Pushes once per file (`mutant-shift/<file-slug>`), creates 1 Draft PR with pending status, polls SonarQube PR quality gate matching local `HEAD` SHA, promotes to Ready on `OK`, and renders `runs/morning-report.md` + `runs/morning-report.html`.

## Setup

- Node.js `22.24.0` (or `>=22.18.0`)
- Copy `.env.example` to `.env` and fill in tokens for live overnight runs.
- If using Tirion with AWS Bedrock (`bedrock-dev` profile), authenticate in this directory before running:

```bash
aws login --profile bedrock-dev
tirion config validate
```

```bash
npm install
npm run typecheck
npm run test:coverage
```

## Judge Local Pull-the-Plug Drill (Zero LLM/Sonar/GitHub Tokens)

> **Note:** This offline drill is strictly for local kill-and-resume verification. It uses live Omega `FileWorkflowRunStore` checkpointing, live crash reconciliation, and live StrykerJS against `unjs/ufo` pinned at commit `f06c800d0c59f2a4a1b9ba65eb6cb61a84419be6` using the recorded patch fixture `fixtures/ufo-url-patch.diff` (network needed only for `pnpm install` on the target repo).

```bash
npm run demo:crash-test
```

Press `Ctrl+C` or `kill -9` mid-run, then re-run `npm run demo:crash-test` to observe `src/reconciler.ts` + Omega `FileWorkflowRunStore` recovery.
