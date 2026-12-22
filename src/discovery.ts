import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { findStrykerConfig } from "./mutator.js";

export type PackageManager = "pnpm" | "yarn" | "npm" | "bun";

export interface RepoDiscovery {
  readonly rootDir: string;
  readonly packageManager: PackageManager;
  readonly vitestConfig?: string;
  readonly hasVitest: boolean;
  readonly strykerConfig?: string;
  readonly isMonorepo: boolean;
  readonly workspaces: readonly string[];
  readonly sourceFiles: readonly string[];
}

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cts", ".cjs"]);
const EXCLUDED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  "coverage",
  ".mutant-shift",
  ".stryker-tmp",
  ".git",
  "__tests__",
  "__mocks__",
  "fixtures",
]);

const CONFIG_EXTS = ["ts", "mts", "cts", "js", "mjs", "cjs"] as const;

function readJsonSafe(filePath: string): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) return undefined;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export function detectPackageManager(rootDir: string): PackageManager {
  if (existsSync(join(rootDir, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(rootDir, "yarn.lock"))) return "yarn";
  if (existsSync(join(rootDir, "package-lock.json"))) return "npm";
  if (existsSync(join(rootDir, "bun.lockb")) || existsSync(join(rootDir, "bun.lock"))) return "bun";

  const pkg = readJsonSafe(join(rootDir, "package.json"));
  const pmField = typeof pkg?.packageManager === "string" ? pkg.packageManager : "";
  if (pmField.startsWith("pnpm")) return "pnpm";
  if (pmField.startsWith("yarn")) return "yarn";
  if (pmField.startsWith("bun")) return "bun";
  if (pmField.startsWith("npm")) return "npm";

  return "npm";
}

export function getPackageManagerRunner(pm: PackageManager): {
  readonly command: string;
  readonly prefixArgs: readonly string[];
} {
  if (pm === "pnpm") return { command: "pnpm", prefixArgs: ["exec"] };
  if (pm === "yarn") return { command: "yarn", prefixArgs: [] };
  if (pm === "bun") return { command: "bunx", prefixArgs: [] };
  return { command: "npx", prefixArgs: [] };
}

export function detectVitestConfig(rootDir: string): string | undefined {
  for (const ext of CONFIG_EXTS) {
    const candidate = `vitest.config.${ext}`;
    if (existsSync(join(rootDir, candidate))) {
      return candidate;
    }
  }
  for (const ext of CONFIG_EXTS) {
    const candidate = `vite.config.${ext}`;
    const full = join(rootDir, candidate);
    if (existsSync(full)) {
      const content = readFileSync(full, "utf8");
      if (/\btest\s*:/.test(content)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function parsePnpmWorkspaceYaml(content: string): string[] {
  const patterns: string[] = [];
  let inPackages = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    if (/^packages\s*:/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages) {
      if (line.startsWith("-")) {
        const val = line.slice(1).trim().replace(/^['"]|['"]$/g, "");
        if (val) patterns.push(val);
      } else if (/^[a-zA-Z0-9_-]+\s*:/.test(line)) {
        inPackages = false;
      }
    }
  }
  return patterns;
}

function expandWorkspacePattern(rootDir: string, pattern: string): string[] {
  const clean = pattern.replace(/\/+$/, "");
  if (!clean) return [];

  if (!clean.includes("*")) {
    const full = join(rootDir, clean);
    return existsSync(full) && statSync(full).isDirectory() ? [clean] : [];
  }

  const parts = clean.split("/").filter(Boolean);
  let currentDirs = [rootDir];

  for (const part of parts) {
    const nextDirs: string[] = [];
    for (const dir of currentDirs) {
      if (!existsSync(dir)) continue;
      if (part === "*") {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory() && !EXCLUDED_DIRS.has(entry.name)) {
            nextDirs.push(join(dir, entry.name));
          }
        }
      } else if (part === "**") {
        const stack = [dir];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          nextDirs.push(cur);
          for (const entry of readdirSync(cur, { withFileTypes: true })) {
            if (entry.isDirectory() && !EXCLUDED_DIRS.has(entry.name)) {
              stack.push(join(cur, entry.name));
            }
          }
        }
      } else {
        const target = join(dir, part);
        if (existsSync(target) && statSync(target).isDirectory()) {
          nextDirs.push(target);
        }
      }
    }
    currentDirs = nextDirs;
  }

  return currentDirs
    .map((d) => relative(rootDir, d).replaceAll("\\", "/"))
    .filter((d) => d.length > 0);
}

export function detectWorkspaces(rootDir: string): string[] {
  let rawPatterns: string[] = [];

  const pnpmWsPath = join(rootDir, "pnpm-workspace.yaml");
  if (existsSync(pnpmWsPath)) {
    rawPatterns = parsePnpmWorkspaceYaml(readFileSync(pnpmWsPath, "utf8"));
  } else {
    const pkg = readJsonSafe(join(rootDir, "package.json"));
    const ws = pkg?.workspaces;
    if (Array.isArray(ws)) {
      rawPatterns = ws.filter((x): x is string => typeof x === "string");
    } else if (ws && typeof ws === "object" && Array.isArray((ws as { packages?: unknown }).packages)) {
      rawPatterns = (ws as { packages: unknown[] }).packages.filter(
        (x): x is string => typeof x === "string",
      );
    }
  }

  if (rawPatterns.length === 0) return [];

  const included = new Set<string>();
  const excluded = new Set<string>();

  for (const pat of rawPatterns) {
    if (pat.startsWith("!")) {
      for (const d of expandWorkspacePattern(rootDir, pat.slice(1))) {
        excluded.add(d);
      }
    } else {
      for (const d of expandWorkspacePattern(rootDir, pat)) {
        included.add(d);
      }
    }
  }

  return [...included].filter((d) => !excluded.has(d)).sort((a, b) => a.localeCompare(b));
}

export function isEligibleDiscoveredFile(relPath: string): boolean {
  const norm = relPath.replaceAll("\\", "/");
  const segments = norm.split("/");
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (EXCLUDED_DIRS.has(segments[i])) return false;
  }

  const fileName = segments[segments.length - 1] ?? "";
  if (fileName.endsWith(".d.ts")) return false;
  if (/\.(test|spec)\.[^.]+$/i.test(fileName)) return false;
  if (/\.config\.[^.]+$/i.test(fileName)) return false;

  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx === -1) return false;
  const ext = fileName.slice(dotIdx);
  return SOURCE_EXTENSIONS.has(ext);
}

export function discoverSourceFiles(rootDir: string): string[] {
  const results: string[] = [];

  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else {
        const rel = relative(rootDir, join(dir, entry.name)).replaceAll("\\", "/");
        if (isEligibleDiscoveredFile(rel)) {
          results.push(rel);
        }
      }
    }
  }

  if (existsSync(rootDir)) {
    walk(rootDir);
  }
  return results.sort((a, b) => a.localeCompare(b));
}

export function hasVitestDependency(rootDir: string): boolean {
  const pkg = readJsonSafe(join(rootDir, "package.json"));
  if (!pkg) return false;
  const deps = pkg.dependencies as Record<string, unknown> | undefined;
  const devDeps = pkg.devDependencies as Record<string, unknown> | undefined;
  const peerDeps = pkg.peerDependencies as Record<string, unknown> | undefined;
  return Boolean(deps?.vitest || devDeps?.vitest || peerDeps?.vitest);
}

export function discoverRepo(rootDir: string): RepoDiscovery {
  const packageManager = detectPackageManager(rootDir);
  const vitestConfig = detectVitestConfig(rootDir);
  const hasVitest = vitestConfig !== undefined || hasVitestDependency(rootDir);
  const strykerConfig = findStrykerConfig(rootDir);
  const workspaces = detectWorkspaces(rootDir);
  const sourceFiles = discoverSourceFiles(rootDir);

  return {
    rootDir,
    packageManager,
    vitestConfig,
    hasVitest,
    strykerConfig,
    isMonorepo: workspaces.length > 0,
    workspaces,
    sourceFiles,
  };
}
