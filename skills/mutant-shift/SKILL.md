---
name: mutant-shift
description: Autonomous mutation-testing and test-generation CLI (`mutant-shift`) for Vitest + StrykerJS repositories. Use when checking repo readiness (`doctor`), scanning for surviving mutants (`scan`), killing mutants in a file (`fix`), or running an overnight shift (`shift`).
---

# Mutant Shift Skill

You are operating the `mutant-shift` CLI in a target TypeScript/JavaScript repository.

## Strict Safety & Approval Rules

1. **Auto-allowed (read-only / deterministic, zero LLM cost):**
   - `mutant-shift doctor --json`
   - `mutant-shift scan [<file>] --json`
   - `mutant-shift report --json`
2. **Require explicit user confirmation before running:**
   - `mutant-shift fix <file> --apply` (modifies working tree)
   - `mutant-shift shift --open-pr` (pushes branches and opens GitHub PRs)
   - Any `fix` or `shift` invocation that incurs LLM API spend (unless `--offline-drill` or a free/local model is explicitly requested).
3. **Never:**
   - Edit production source files under `src/` to make mutants easier to kill.
   - Disable or bypass the deterministic diff guard (`src/guard.ts`).
   - Add `.skip`, `.only`, `.todo`, `NOSONAR`, snapshots, or weak-only matchers (`toBeDefined`, `toBeTruthy`, `not.toBeNull`).
   - Print, log, or commit API keys or tokens (`GITHUB_TOKEN`, `SONAR_TOKEN`, `*_API_KEY`).

## Standard Workflow

1. **Check environment & baseline tests:**
   ```bash
   npx mutant-shift doctor --json
   ```
   Exit `0` = ready; `2` = missing config/env; `3` = baseline tests failing.

2. **Scan for surviving mutants (LLM-free):**
   ```bash
   npx mutant-shift scan [src/target.ts] --json
   ```
   Inspect `results[].clusters` (`tier1_priority` first: `ConditionalExpression`, `EqualityOperator`, `LogicalOperator`, `ArithmeticOperator`).

3. **Kill mutants in a single file (safe patch-only default):**
   ```bash
   npx mutant-shift fix src/target.ts --json
   ```
   Emits a verified patch to `.mutant-shift/patches/<slug>.patch` without leaving dirty working-tree edits unless `--apply` is passed.

4. **Overnight shift (optional PRs & morning report):**
   ```bash
   npx mutant-shift shift --hours 4 --max-cost-usd 1.00 --json
   ```
   Use `--open-pr --gate ci` (or `--gate sonar`) to push branches and promote PRs only after checks pass.
