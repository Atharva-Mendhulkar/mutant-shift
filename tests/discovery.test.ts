import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  detectPackageManager,
  detectVitestConfig,
  detectWorkspaces,
  discoverRepo,
  discoverSourceFiles,
  getPackageManagerRunner,
} from "../src/discovery.js";

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ms-disc-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("discovery", () => {
  test("detects package manager from lockfiles and packageManager field", () => {
    const pnpmRepo = makeTempRepo();
    writeFileSync(join(pnpmRepo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    expect(detectPackageManager(pnpmRepo)).toBe("pnpm");
    expect(getPackageManagerRunner("pnpm")).toEqual({ command: "pnpm", prefixArgs: ["exec"] });

    const yarnRepo = makeTempRepo();
    writeFileSync(join(yarnRepo, "yarn.lock"), "");
    expect(detectPackageManager(yarnRepo)).toBe("yarn");
    expect(getPackageManagerRunner("yarn")).toEqual({ command: "yarn", prefixArgs: [] });

    const npmRepo = makeTempRepo();
    writeFileSync(join(npmRepo, "package-lock.json"), "{}");
    expect(detectPackageManager(npmRepo)).toBe("npm");
    expect(getPackageManagerRunner("npm")).toEqual({ command: "npx", prefixArgs: [] });

    const fieldRepo = makeTempRepo();
    writeFileSync(join(fieldRepo, "package.json"), JSON.stringify({ packageManager: "pnpm@9.1.0" }));
    expect(detectPackageManager(fieldRepo)).toBe("pnpm");

    const defaultRepo = makeTempRepo();
    expect(detectPackageManager(defaultRepo)).toBe("npm");
  });

  test("detects vitest.config.* and vite.config.* with test block", () => {
    const vitestRepo = makeTempRepo();
    writeFileSync(join(vitestRepo, "vitest.config.mts"), "export default {};\n");
    expect(detectVitestConfig(vitestRepo)).toBe("vitest.config.mts");

    const viteWithTest = makeTempRepo();
    writeFileSync(join(viteWithTest, "vite.config.ts"), "export default { test: { globals: true } };\n");
    expect(detectVitestConfig(viteWithTest)).toBe("vite.config.ts");

    const viteWithoutTest = makeTempRepo();
    writeFileSync(join(viteWithoutTest, "vite.config.ts"), "export default { plugins: [] };\n");
    expect(detectVitestConfig(viteWithoutTest)).toBeUndefined();

    const zeroConfigVitest = makeTempRepo();
    writeFileSync(join(zeroConfigVitest, "package.json"), JSON.stringify({ devDependencies: { vitest: "^4.1.5" } }));
    expect(detectVitestConfig(zeroConfigVitest)).toBeUndefined();
    expect(discoverRepo(zeroConfigVitest).hasVitest).toBe(true);
  });

  test("detects monorepo workspaces from pnpm-workspace.yaml and package.json#workspaces", () => {
    const pnpmWs = makeTempRepo();
    mkdirSync(join(pnpmWs, "packages", "core"), { recursive: true });
    mkdirSync(join(pnpmWs, "packages", "cli"), { recursive: true });
    mkdirSync(join(pnpmWs, "packages", "ignored"), { recursive: true });
    writeFileSync(
      join(pnpmWs, "pnpm-workspace.yaml"),
      [
        "packages:",
        "  - 'packages/*' # all packages",
        "  - '!packages/ignored'",
      ].join("\n"),
    );
    expect(detectWorkspaces(pnpmWs)).toEqual(["packages/cli", "packages/core"]);

    const npmWs = makeTempRepo();
    mkdirSync(join(npmWs, "apps", "web"), { recursive: true });
    writeFileSync(
      join(npmWs, "package.json"),
      JSON.stringify({ workspaces: { packages: ["apps/*"] } }),
    );
    expect(detectWorkspaces(npmWs)).toEqual(["apps/web"]);

    const singleRepo = makeTempRepo();
    expect(detectWorkspaces(singleRepo)).toEqual([]);
  });

  test("discovers TS/JS source files while excluding build, test, config, and fixture paths", () => {
    const repo = makeTempRepo();
    writeFileSync(join(repo, "vitest.config.ts"), "export default {};\n");
    writeFileSync(join(repo, "pnpm-lock.yaml"), "");

    const create = (rel: string) => {
      const full = join(repo, rel);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, "export const x = 1;\n");
    };

    // Included
    create("src/app.ts");
    create("src/component.tsx");
    create("src/legacy.js");
    create("src/widget.jsx");
    create("src/mod.mts");
    create("src/esm.mjs");
    create("src/cjs.cts");
    create("src/old.cjs");

    // Excluded
    create("node_modules/pkg/index.js");
    create("dist/app.js");
    create("build/app.js");
    create(".next/server/app.js");
    create("coverage/lcov.js");
    create(".mutant-shift/tmp/helper.js");
    create("src/types.d.ts");
    create("src/app.test.ts");
    create("src/app.spec.tsx");
    create("src/__tests__/app.ts");
    create("src/__mocks__/fs.ts");
    create("src/custom.config.ts");
    create("fixtures/sample.ts");

    expect(discoverSourceFiles(repo)).toEqual([
      "src/app.ts",
      "src/cjs.cts",
      "src/component.tsx",
      "src/esm.mjs",
      "src/legacy.js",
      "src/mod.mts",
      "src/old.cjs",
      "src/widget.jsx",
    ]);

    const discovery = discoverRepo(repo);
    expect(discovery.packageManager).toBe("pnpm");
    expect(discovery.vitestConfig).toBe("vitest.config.ts");
    expect(discovery.isMonorepo).toBe(false);
    expect(discovery.sourceFiles).toHaveLength(8);
  });
});
