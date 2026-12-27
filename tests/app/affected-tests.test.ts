import { execFileSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  affectedTestRules,
  affectsEveryTest,
  applyRules,
  quickIntegrationTests,
} from "../../scripts/affected-test-rules";
import {
  changedUiText,
  changesSinceTarget,
  onlyScriptsChanged,
  specsWithText,
} from "../../scripts/affected-tests";

const root = resolve(import.meta.dirname, "../..");
const affectedBy = (path: string) => [...applyRules([path]).added.keys()];

describe("path rules", () => {
  it.each([
    ["src/renderer/styles.css", "tests/app/renderer/typography.test.ts"],
    ["src/renderer/styles.css", "tests/app/services/remote-access/sign-in-pages.test.ts"],
    [
      "src/services/agent/runtime/prompts/new-role.md",
      "tests/app/agent/cake-owned-prompt-catalog.test.ts",
    ],
    ["docs/agent/new-guide.md", "tests/app/agent/cake-agent-documentation.test.ts"],
    ["scripts/guarded-claude", "tests/app/services/integrations/guarded-claude.test.ts"],
    ["scripts/start-snapshot.mjs", "tests/app/electron-run-queue.test.ts"],
    ["tests/fixtures/fake-claude.ts", "tests/helpers/fakeClaude.ts"],
    ["src/services/local-mcp/LocalMcpListener.ts", "tests/app/backend/lazy-imports.test.ts"],
    ["src/renderer/workers/diagram.worker.ts", "tests/app/renderer/diagram.test.ts"],
    [
      "src/renderer/workers/syntax-highlighter.worker.ts",
      "tests/app/renderer/syntax-highlighter.test.ts",
    ],
  ])("a change to %s selects %s", (path, test) => {
    expect(affectedBy(path)).toContain(test);
  });

  it("selects nothing for a file no test depends on", () => {
    expect(applyRules(["docs/development/dictation.md"])).toEqual({
      added: new Map(),
      consider: [],
    });
  });

  it("names only files that exist", () => {
    const missing = [
      ...affectedTestRules.flatMap(({ affects }) => affects),
      ...quickIntegrationTests,
    ].filter((path) => !existsSync(join(root, path)));
    const unused = affectedTestRules
      .flatMap(({ files }) => files)
      .filter((glob) => globSync(glob, { cwd: root }).length === 0);
    expect({ missing, unused }).toEqual({ missing: [], unused: [] });
  });

  it("lets package scripts change without running every test", () => {
    const before = JSON.stringify({ scripts: { a: "1" }, dependencies: { x: "1" } });
    const script = JSON.stringify({ scripts: { a: "2", b: "1" }, dependencies: { x: "1" } });
    const dependency = JSON.stringify({ scripts: { a: "1" }, dependencies: { x: "2" } });
    expect(onlyScriptsChanged(before, script)).toBe(true);
    expect(onlyScriptsChanged(before, dependency)).toBe(false);
  });
});

/** Tests often write their own copies of these in a temporary directory. */
const commonNames = new Set(["package.json", "README.md", "AGENTS.md", "DESIGN.md"]);
const usesFilesOrPrograms = /from "(node:fs|node:fs\/promises|node:child_process|esbuild)"/;
const importSpecifier =
  /\bfrom\s+"[^"]+"|\bimport\s+"[^"]+"|\bimport\(\s*"[^"]+"|\bvi\.\w+(<[^(]*>)?\(\s*"[^"]+"/g;

/** Repository files and directories that a source file names in a string, other than its imports. */
function namedPaths(file: string, source: string) {
  const found = new Set<string>();
  for (const [, , text] of source
    .replace(importSpecifier, "")
    .matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])+)\1/g)) {
    const path = text!.replace(/[*{].*$/, "");
    if (!/^\.{0,2}[\w@.-]*\/|^[\w-]+\.[\w.-]+$/.test(path) || commonNames.has(path)) continue;
    for (const from of [dirname(join(root, file)), root])
      for (const extension of ["", ".ts", ".tsx"]) {
        const target = relative(root, resolve(from, path + extension));
        if (!target || target.startsWith("..") || target.startsWith("node_modules")) continue;
        if (existsSync(join(root, target))) found.add(target);
      }
  }
  return [...found];
}

function uncoveredPaths(file: string, source: string) {
  const patterns = affectedTestRules
    .filter(({ affects }) => affects.includes(file))
    .flatMap(({ files }) => files);
  const covered = new Set([...globSync(patterns, { cwd: root }), ...affectsEveryTest]);
  // A test that writes a file uses its own copy in a temporary directory.
  const written = new Set(
    [...source.matchAll(/\bwriteFile(?:Sync)?\([^"\n]*"([^"]+)"/g)].map(([, path]) => path),
  );
  return namedPaths(file, source).filter(
    (path) =>
      !written.has(path) &&
      !covered.has(path) &&
      ![...covered].some((name) => name.startsWith(`${path}/`)),
  );
}

describe("files that tests use without importing them", () => {
  it("all have a rule in scripts/affected-test-rules.ts", () => {
    const files = globSync("tests/{app,helpers}/**/*.{ts,tsx}", { cwd: root }).filter(
      (file) => file !== "tests/app/affected-tests.test.ts",
    );
    const uncovered = files.flatMap((file) => {
      const source = readFileSync(join(root, file), "utf8");
      if (!usesFilesOrPrograms.test(source)) return [];
      return uncoveredPaths(file, source).map((path) => `${file} uses ${path}`);
    });
    expect(uncovered, "Add a rule for each in scripts/affected-test-rules.ts").toEqual([]);
  });

  it("do not include a copy that the test writes itself", () => {
    const source = 'writeFileSync(join(root, "scripts/build.mjs"), "stand-in")';
    expect(uncoveredPaths("tests/app/new.test.ts", source)).toEqual([]);
  });

  it("include every worker that the app loads by URL", () => {
    const uncovered = globSync("src/**/*.{ts,tsx}", { cwd: root }).flatMap((file) =>
      [
        ...readFileSync(join(root, file), "utf8").matchAll(
          /new Worker\(\s*new URL\("([^"]+)", import\.meta\.url\)/g,
        ),
      ]
        .map(([, url]) => join(dirname(file), url!))
        .filter((worker) => affectedBy(worker).length === 0),
    );
    expect(uncovered).toEqual([]);
  });

  it.each([
    ['readFileSync("src/renderer/styles.css", "utf8")', "src/renderer/styles.css"],
    ['new URL("../../docs/agent/", import.meta.url)', "docs/agent"],
    ['spawnSync(resolve("scripts/guarded-claude"))', "scripts/guarded-claude"],
    ['globSync(["scripts/**/*.mjs"])', "scripts"],
  ])("are noticed in %s", (source, path) => {
    expect(uncoveredPaths("tests/app/new.test.ts", source)).toContain(path);
  });
});

describe("the comparison point", () => {
  let directory: string | undefined;
  afterEach(() => directory && rmSync(directory, { recursive: true, force: true }));

  it("follows a rebase, and counts uncommitted and untracked files", () => {
    const repository = (directory = mkdtempSync(join(tmpdir(), "affected-tests-")));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: repository,
        encoding: "utf8",
        stdio: "pipe",
      }).trim();
    const commit = (file: string) => {
      writeFileSync(join(repository, file), file);
      git("add", file);
      git("commit", "--no-gpg-sign", "-m", file);
      return git("rev-parse", "HEAD");
    };
    git("init", "-b", "main");
    const start = commit("shared.ts");
    git("switch", "-c", "task");
    commit("mine.ts");
    git("switch", "main");
    const landed = commit("theirs.ts");
    git("switch", "task");
    writeFileSync(join(repository, "shared.ts"), "edited");
    writeFileSync(join(repository, "new file.ts"), "new");

    const files = ["mine.ts", "new file.ts", "shared.ts"];
    expect(changesSinceTarget(repository, "main")).toEqual({
      base: start,
      files,
      newerTargetCommits: 1,
    });
    git("-c", "rebase.autoStash=true", "rebase", "main");
    expect(changesSinceTarget(repository, "main")).toEqual({
      base: landed,
      files,
      newerTargetCommits: 0,
    });
  });

  it("lists both paths of a renamed file", () => {
    const repository = (directory = mkdtempSync(join(tmpdir(), "affected-tests-")));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: repository,
        stdio: "pipe",
      });
    git("init", "-b", "main");
    writeFileSync(join(repository, "old.ts"), "same");
    git("add", ".");
    git("commit", "--no-gpg-sign", "-m", "start");
    git("mv", "old.ts", "new.ts");
    expect(changesSinceTarget(repository, "main").files).toEqual(["new.ts", "old.ts"]);
  });
});

it("suggests the specs that contain changed UI text, best match first", () => {
  const texts = changedUiText(
    [
      "--- a/src/Old Name.tsx",
      '-  <Button className="flex gap-2">Resume session</Button>',
      '+  <Button data-testid="resume-button" label="Continue">Continue session</Button>',
      "+  Waiting for the agent",
      '+  className="text-xs font-medium"',
      '   <p title="Unchanged label" />',
    ].join("\n"),
  );
  expect(texts).toEqual([
    "Resume session",
    "Continue",
    "Continue session",
    "resume-button",
    "Waiting for the agent",
  ]);
  expect(
    specsWithText(texts, [
      { path: "common.spec.ts", source: '"Continue"' },
      { path: "exact.spec.ts", source: '"Resume session" "Continue"' },
      { path: "other.spec.ts", source: '"Settings"' },
    ]),
  ).toEqual([
    { path: "exact.spec.ts", text: "Resume session" },
    { path: "common.spec.ts", text: "Continue" },
  ]);
});
