# Security Policy & Threat Model

## Threat Model

| Threat / Risk | Mitigation in `mutant-shift` |
|---|---|
| **Secret leakage to child processes** | `buildSanitizedChildEnv` (`src/adapters.ts`) restricts `vitest` and `stryker` child processes to an explicit allowlist (`PATH`, `HOME`, `NODE_ENV`, `CI`), stripping `GITHUB_TOKEN`, `SONAR_TOKEN`, and `*_API_KEY`. |
| **Secret leakage in logs & reports** | `redactSecrets` (`src/ledger.ts`) scrubs `ghp_`, `ghs_`, `github_pat_`, `sk-`, `squ_`, and `Bearer <token>` before writing to `shift-log.jsonl` or `stderr`. |
| **Prompt injection from target repo code** | `OpenAiCompatFixerBackend` wraps untrusted repository code in `<untrusted_repository_code>` XML framing with zero shell/tool execution. |
| **Malicious / anti-cheat test diffs** | `validateDiffText` (`src/guard.ts`) rejects edits to non-test files, `.skip`/`.only`/`.todo`, `NOSONAR`, snapshots, zero `expect(` assertions, weak-only matchers, and newly introduced `child_process`, `fetch(`, or `http.request` calls. |
| **Runaway LLM spend or infinite loops** | `fix` and `shift` enforce `--max-cost-usd`, `--max-tokens`, `--max-clusters`, `--fixer-timeout-ms`, and rate-limit backoff/failover before every cluster. |
| **Orphaned child processes & dirty git state** | `reconcileOnStartup` (`src/reconciler.ts`) validates PID start time + cmdline before killing orphaned process groups and resets dirty working trees cleanly. |

## Data Privacy

- **`scan` and `doctor` are 100% local and LLM-free.** No source code leaves your machine.
- **`fix` and `shift`:** When using `openai-compat` or `tirion`, only the target file's surviving mutant snippets and target test file are sent to the configured LLM endpoint (`--model` / `LLM_BASE_URL`).
- **Telemetry:** `mutant-shift` collects zero telemetry. All run logs and reports stay locally under `.mutant-shift/` (or `--runs-dir`).

## Reporting a Vulnerability

Please open a private security advisory on GitHub or contact the repository maintainers directly rather than filing a public issue with exploit details.
