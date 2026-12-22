# Mutant Shift — Morning Report

- **Mutants Killed (Empirical Stryker Proof):** 2
- **NoCoverage Mutants (Tracked Separately, Tier 3):** 91
- **Crash Recoveries Reconciled:** 1
- **Guard Rejections:** 5
- **Suspected Production Bugs (Human Review):** 0
- **Total API Spend:** $0.0000

## File Mutation Baselines
| File | Total | Killed | Survived | NoCoverage | Mutation Score |
|---|---:|---:|---:|---:|---:|
| src/encoding.ts | 43 | 41 | 1 | 1 | 95.35% |
| src/parse.ts | 150 | 129 | 6 | 15 | 86% |
| src/parse.ts | 150 | 133 | 3 | 14 | 88.67% |
| src/parse.ts | 150 | 133 | 3 | 14 | 88.67% |
| src/utils.ts | 470 | 397 | 60 | 13 | 84.47% |
| src/query.ts | 78 | 75 | 2 | 1 | 96.15% |
| src/url.ts | 90 | 68 | 8 | 14 | 75.56% |
| src/punycode.ts | 180 | 121 | 28 | 19 | 73.89% |

## Pull Requests
- PR #2 (src/parse.ts): Gate=OK, Promoted=true — https://github.com/Atharva-Mendhulkar/ufo/pull/2

## Suspected Production Bugs (Human Review)
_None._

## Rejected Anti-Cheat Diffs
- `src/encoding.ts`: zero expect( assertions added
- `src/utils.ts`: non-test file modified: .mutant-shift-tmp/verdict-0c86a5ad60.json
- `src/utils.ts`: non-test file modified: .mutant-shift-tmp/verdict-0c86a5ad60.json
- `src/utils.ts`: non-test file modified: .mutant-shift-tmp/verdict-0c86a5ad60.json
- `src/punycode.ts`: non-test file modified: .mutant-shift-tmp/verdict-ae69224adb.json

## Crash & Recovery Log
- 2026-12-22T05:19:37.393Z: killedPGIDs=[], cleanedTmp=false
