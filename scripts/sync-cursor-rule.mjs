#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const skillPath = resolve(root, "skills", "mutant-shift", "SKILL.md");
const cursorPath = resolve(root, ".cursor", "rules", "mutant-shift.mdc");

const raw = readFileSync(skillPath, "utf8");
const body = raw.replace(/^---\n[\s\S]*?\n---\n*/, "");

const mdc = [
  "---",
  "description: Mutant Shift CLI workflow and safety rules for mutation testing",
  "globs:",
  "alwaysApply: false",
  "---",
  "",
  body.trimEnd(),
  "",
].join("\n");

mkdirSync(dirname(cursorPath), { recursive: true });
writeFileSync(cursorPath, mdc, "utf8");
console.log(`Synced ${cursorPath} from ${skillPath}`);
