import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const siteRoot = resolve(here, "..");
const repoRoot = resolve(siteRoot, "..");
const outDir = resolve(siteRoot, "src", "data");

mkdirSync(outDir, { recursive: true });

copyFileSync(resolve(repoRoot, "skills", "mutant-shift", "SKILL.md"), resolve(outDir, "SKILL.md"));
copyFileSync(resolve(repoRoot, ".cursor", "rules", "mutant-shift.mdc"), resolve(outDir, "mutant-shift.mdc"));

const logLines = readFileSync(resolve(repoRoot, "runs", "shift-log.jsonl"), "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => JSON.parse(line));

writeFileSync(resolve(outDir, "shift-log.json"), `${JSON.stringify(logLines, null, 2)}\n`, "utf8");
