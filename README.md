<a id="readme-top"></a>

<!-- PROJECT LOGO -->
<br />
<div align="center">
  <a href="https://github.com/Atharva-Mendhulkar/mutant-shift">
    <img src="assets/logo.svg" alt="mutant-shift logo" width="90" height="90" />
  </a>

  <h1 align="center">mutant-shift</h1>

  <p align="center">
    <strong>Guarded, Empirically Verified Autonomous Mutation-Testing Agent Crew</strong>
    <br />
    Omega Orchestration &middot; StrykerJS Kill Proof &middot; Tirion &amp; OpenAI-Compat Fixers &middot; Local Ollama Failover &middot; SonarQube Cloud Gates
    <br />
    <br />
    <a href="https://d2ql3p1doaded7.cloudfront.net"><strong>Live Showcase &amp; Guard Playground</strong></a>
    &middot;
    <a href="SECURITY.md"><strong>Security &amp; Threat Model</strong></a>
    &middot;
    <a href="runs/morning-report.md"><strong>6-Hour Shift Report</strong></a>
    &middot;
    <a href="https://sonarcloud.io/project/overview?id=Atharva-Mendhulkar_mutant-shift"><strong>SonarQube Cloud</strong></a>
  </p>
</div>

---

## Overview

**mutant-shift** turns mutation testing from a slow diagnostic report into an **unattended, empirically verified test-hardening pipeline** for TypeScript and JavaScript (Vitest) repositories.

Line coverage is a broken proxy for test quality: production libraries routinely report 95%+ line coverage while letting real logic mutations survive. Unsupervised coding agents cannot be trusted overnight either—they edit production files, cheat with `.skip` or empty assertions, leak CI secrets, or burn unbounded API spend.

**mutant-shift** enforces non-negotiable guardrails on every candidate test patch:
1. **Zero production edits** (`test/`, `tests/`, `*.test.ts`, `*.spec.ts` only).
2. **Deterministic static diff guard** (`src/guard-rules.ts` — shared identically by the CLI and the live browser playground).
3. **2× Vitest anti-flake verification** followed by a **StrykerJS re-run** proving `Survived → Killed`.
4. **Hard budget, token, and wall-clock ceilings** with automatic `$0` local **Ollama** failover on HTTP 429 rate-limit exhaustion.

---

## 6-Hour Unattended Shift Results (`$0.0000` Spend)

Verified end-to-end in [`runs/shift-log.jsonl`](runs/shift-log.jsonl) and [`runs/morning-report.md`](runs/morning-report.md):

| Metric | Recorded Result | Evidence |
| :--- | :--- | :--- |
| **Unattended Window** | **6h 00m 51s** (`21,651.1 s`, `67` ledger events) | [`runs/shift-log.jsonl`](runs/shift-log.jsonl) |
| **Total API Spend** | **`$0.0000`** (OpenRouter `:free` → sticky `ollama:qwen3.5:9b` failover) | [`runs/morning-report.md`](runs/morning-report.md) |
| **`src/query.ts` Benchmark** | **`85.9% → 96.15%`** (`67 → 75` killed, SonarQube Gate `OK`) | [`runs/shift-log.jsonl`](runs/shift-log.jsonl) |
| **`src/parse.ts` Benchmark** | **`86.0% → 88.67%`** (`129 → 133` killed, SonarQube Gate `OK`) | [`runs/morning-report.md`](runs/morning-report.md) |
| **Anti-Cheat Guard Rejections** | **`5` diffs rejected & reverted** (`zero expect(` & temp artifacts) | [`runs/morning-report.md`](runs/morning-report.md) |
| **Self-Hosting Quality Gate** | **SonarQube Cloud `OK`** (`86.9%` new-code coverage, `0.0%` duplication) | [SonarQube Dashboard](https://sonarcloud.io/project/overview?id=Atharva-Mendhulkar_mutant-shift) |

---

## System Architecture

```mermaid
flowchart TD
    subgraph CLI ["Mutant Shift CLI (dist/cli.js)"]
        CMD["doctor | scan | fix | shift | report"]
        DISC["Zero-Config Discovery\n(pnpm / yarn / npm, Vitest, Monorepos)"]
    end

    subgraph Engine ["Omega Checkpointed Orchestrator (src/workflow.ts)"]
        REC["Crash Reconciler (src/reconciler.ts)\nPID + PGID + Start-Time Verification"]
        MUT["StrykerJS Runner (src/mutator.ts)\nEphemeral Config + Per-File Cache"]
        TRI["Deterministic / LLM Triage (src/triage.ts)\nTier 1 Priority -> Tier 2 -> Tier 3 NoCoverage"]
    end

    subgraph Sandbox ["Token-Stripped Fixer & Guardrails"]
        BACK["FixerBackend (src/adapters.ts)\nTirion CLI | OpenAI-Compat HTTP"]
        FAIL["429 Exponential Backoff -> Sticky Ollama Failover\n(src/fixer.ts + src/ledger.ts)"]
        GUARD["Deterministic Diff Guard (src/guard-rules.ts)\nNo src/ edits, .skip, NOSONAR, fetch(, weak matchers"]
        PROOF["2x Vitest Anti-Flake + Stryker Re-Run\nSurvived -> Killed Proof (src/guard.ts)"]
    end

    subgraph Publish ["Gatekeeper, Reports & Web Showcase"]
        GATE["Draft PR Gatekeeper (src/gatekeeper.ts)\n--gate none | ci | sonar"]
        REP["Morning Report (src/report.ts)\nJSONL Ledger -> MD + HTML"]
        WEB["Static Showcase (website/)\nS3 + CloudFront OAC"]
    end

    CMD --> DISC --> REC --> MUT --> TRI --> BACK
    BACK --> FAIL --> GUARD --> PROOF
    PROOF -->|Verified Kill| GATE --> REP
    PROOF -->|Rejected / Unkilled| REC
    GUARD -.->|Shared Pure Rules| WEB
```

---

## Core Architectural Pillars

### 1. Deterministic Diff Guard & Empirical Kill Proof
- Pure rule engine ([`src/guard-rules.ts`](src/guard-rules.ts)) blocks production edits (`src/`), `.skip`/`.only`/`.todo`, `NOSONAR`, snapshots, `child_process`, `fetch(`, `http.request`, zero `expect(`, and weak-only matchers (`toBeDefined`, `toBeTruthy`, `not.toBeNull`).
- Candidate patches must pass **2× `vitest run`** (anti-flake) and a **StrykerJS re-run** proving at least one targeted mutant flipped `Survived → Killed`.

### 2. Token-Stripped Sandbox & Secret Redaction
- `vitest` and `stryker` child processes run with `inheritEnv: false` and a strict allowlist (`PATH`, `HOME`, `NODE_ENV`, `CI` only).
- `TirionFixerBackend` strips `SONAR_TOKEN`, `GITHUB_TOKEN`, and `GH_TOKEN`.
- `OpenAiCompatFixerBackend` uses zero shell/tool execution, wraps repository code in `<untrusted_repository_code>` XML blocks, and scrubs `ghp_`, `ghs_`, `github_pat_`, `sk-`, `squ_`, and `Bearer` tokens via `redactSecrets` before writing logs.

### 3. Crash Reconciliation & Omega Checkpointing
- Tracks active child `{ pid, pgid, startTime, cmdline }` in `active-pids.json` and verifies process identity against OS PID reuse before `SIGKILL`ing orphaned process groups on restart.
- Uses Omega `FileWorkflowRunStore` (`omega-runs.json`) + `FileMemoryStore` (`SUSPECTED_EQUIVALENT` 1-strike memory, never poisoned by `INFRA_ERROR`).

### 4. Automatic 429 Backoff & Local Ollama Failover
- Detects HTTP 429 / quota exhaustion across both non-zero Tirion exits and HTTP responses.
- Retries with exponential backoff (`2s`, `4s`, `8s`) and fails over with a sticky 30-minute or shift-long cooldown to `TIRION_FALLBACK_MODEL` (e.g., local `ollama:qwen3.5:9b`).

### 5. Zero-Config Discovery, GitHub Action & Agent Skill
- Auto-detects `pnpm` / `yarn` / `npm` / `bun`, Vitest configs (including zero-config `package.json` Vitest), and monorepo workspaces.
- Ships a composite GitHub Action ([`action.yml`](action.yml)) with `GITHUB_TOKEN` pre-flight validation, plus a canonical agent skill ([`skills/mutant-shift/SKILL.md`](skills/mutant-shift/SKILL.md)) and generated Cursor rule ([`.cursor/rules/mutant-shift.mdc`](.cursor/rules/mutant-shift.mdc)).

---

## Repository Directory Structure

```text
mutant-shift/
├── .github/workflows/          # CI: typecheck, Vitest coverage, SonarQube Cloud scan
├── .cursor/rules/              # Generated Cursor rule synced from SKILL.md
├── assets/                     # Project logo SVG
├── fixtures/                   # Pinned ufo-url-patch.diff for offline pull-the-plug drill
├── runs/                       # Committed 6-hour shift ledger & Morning Report (MD + HTML)
├── scripts/
│   └── sync-cursor-rule.mjs    # Syncs skills/mutant-shift/SKILL.md -> .cursor/rules/
├── skills/mutant-shift/
│   └── SKILL.md                # Canonical agent skill (Claude Code, Codex, Gemini CLI)
├── src/
│   ├── adapters.ts             # Sanitized child env, TirionFixerBackend, OpenAiCompatFixerBackend, Sonar
│   ├── cli.ts                  # Subcommand CLI (doctor, scan, fix, shift, report) + --json + exit codes
│   ├── discovery.ts            # Package manager, Vitest config, monorepo & TS/JS file discovery
│   ├── fixer.ts                # Cluster fixer loop, 429 failover, 1-strike memory
│   ├── gatekeeper.ts           # Draft PR creation & --gate none|ci|sonar promotion
│   ├── guard-rules.ts          # Pure browser-safe static diff guard rules
│   ├── guard.ts                # 2x Vitest anti-flake + Stryker kill proof
│   ├── index.ts                # Legacy shift entrypoint
│   ├── ledger.ts               # JSONL event logger, secret redactor & rate-limit backoff
│   ├── mutator.ts              # StrykerJS runner with ephemeral config & incremental cache
│   ├── reconciler.ts           # PID-reuse-safe orphan PGID cleanup & git reset
│   ├── report.ts               # Morning Report MD + HTML renderer (with token/cost breakdown)
│   ├── scout.ts                # SonarQube coverage ranking
│   ├── triage.ts               # Mutant clustering with deterministic Tier 1/2/3 fallback
│   ├── types.ts                # Shared TypeScript contracts
│   └── workflow.ts             # Omega checkpointed shift orchestrator
├── tests/                      # 13 Vitest suites (63/63 tests, 90.65% coverage)
├── website/                    # Vite + React + Tailwind + CodeMirror 6 showcase (AWS CloudFront)
├── action.yml                  # Composite GitHub Action wrapper
├── SECURITY.md                 # Threat model & data privacy matrix
└── package.json                # Package manifest, bin entry & scripts
```

---

## Verification & Testing Matrix

Every module is verified by automated Vitest suites (`npm run test:coverage` — **63/63 tests passing, 90.65% overall coverage**):

| Test Suite | Target Layer | Tests | Result |
| :--- | :--- | :--- | :--- |
| `tests/adapters.test.ts` | Sanitized env, `OpenAiCompatFixerBackend`, Tirion & Sonar | 8 tests | Passed |
| `tests/cli.test.ts` | `doctor`, `scan`, `fix`, `shift`, `report`, `--json`, exit codes | 7 tests | Passed |
| `tests/core.test.ts` | Mutant key hashing & tier classification | 4 tests | Passed |
| `tests/discovery.test.ts` | Package managers, Vitest configs, monorepos | 4 tests | Passed |
| `tests/fixer.test.ts` | Outcome taxonomy, 429 retry & sticky Ollama failover | 5 tests | Passed |
| `tests/gatekeeper.test.ts` | Draft PRs, `--gate none\|ci\|sonar`, `detectDefaultBranch` | 4 tests | Passed |
| `tests/guard.test.ts` | Anti-cheat rules, `.mutant-shift-tmp/` ignore, kill proof | 9 tests | Passed |
| `tests/mutator.test.ts` | Ephemeral Stryker config & `mutation.json` parsing | 7 tests | Passed |
| `tests/reconciler.test.ts` | PID-reuse verification & orphan cleanup | 2 tests | Passed |
| `tests/report.test.ts` | Morning Report MD/HTML & cost breakdown | 1 test | Passed |
| `tests/scout.test.ts` | File ranking & exclusions | 2 tests | Passed |
| `tests/triage.test.ts` | LLM clustering & deterministic 429 fallback | 4 tests | Passed |
| `tests/workflow.test.ts` | Omega checkpointing, `--shift-hours`, budget caps | 6 tests | Passed |
| **Total** | **Full TypeScript & CLI Coverage** | **63 tests** | **100% Passed** |

---

## Getting Started

### Prerequisites
- **Node.js**: `>=22.18.0`
- **Git**

### 1. Installation
```bash
git clone https://github.com/Atharva-Mendhulkar/mutant-shift.git
cd mutant-shift
npm install
npm run build
```

### 2. CLI Commands
```bash
# 1. Preflight environment check (zero API keys)
node dist/cli.js doctor --cwd /path/to/repo --json

# 2. Scan surviving mutants on a single file (zero API keys)
node dist/cli.js scan src/query.ts --cwd /path/to/repo

# 3. Generate & prove a verified .patch locally (cost-capped)
OPENROUTER_API_KEY=... node dist/cli.js fix src/query.ts --cwd /path/to/repo --max-cost-usd 0.50

# 4. Run a bounded overnight shift (opt-in PR creation)
node dist/cli.js shift --cwd /path/to/repo --hours 2 --max-files 5 --max-cost-usd 2.00 --open-pr --gate ci
```

### 3. Judge Local Pull-the-Plug Drill (Zero LLM / Sonar / GitHub Tokens)
```bash
npm run demo:crash-test -- --target ../night-shift-benchmark/ufo-fork
```
Press `Ctrl+C` or `kill -9` mid-run, then re-run the same command to observe `src/reconciler.ts` + Omega `FileWorkflowRunStore` recovery.

### 4. Available NPM Scripts

| Command | Description |
| :--- | :--- |
| `npm run build` | Compile TypeScript into executable `dist/cli.js` |
| `npm run typecheck` | Run `tsc --noEmit` across `src/` and `tests/` |
| `npm test` | Run all 63 Vitest unit & integration tests |
| `npm run test:coverage` | Run Vitest with V8 coverage (`coverage/lcov.info`) |
| `npm run sync:skill` | Sync `skills/mutant-shift/SKILL.md` to `.cursor/rules/mutant-shift.mdc` |
| `npm run demo:crash-test` | Run the offline pull-the-plug crash-recovery drill |

---

## Tested Models

| Model / Backend | Cost | Observed Behavior |
| :--- | :--- | :--- |
| `nvidia/nemotron-3-ultra-550b-a55b:free` (OpenRouter via Tirion) | `$0.00` | Fast (~38–46s/cluster); subject to OpenRouter daily free-tier limits |
| `qwen3.5:9b` (Local Ollama `http://127.0.0.1:11434`) | `$0.00` | 100% air-gapped automatic fallback on 429; slower on large files |
| `openai/gpt-4.1-mini` (`openai-compat` HTTP backend) | Paid | Recommended for GitHub Actions (`--max-cost-usd 2.00`) |

---

## Contributing

Contributions are welcome! Please follow these steps:
1. Fork the repository.
2. Create a feature branch: `git checkout -b feature/my-feature`.
3. Verify typecheck and tests pass: `npm run typecheck && npm run test:coverage`.
4. Commit your changes with a conventional commit message and open a Pull Request.

---

## License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for details.

<p align="right">(<a href="#readme-top">back to top</a>)</p>
