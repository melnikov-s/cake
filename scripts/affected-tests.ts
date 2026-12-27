import { execFileSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createVitest, type CliOptions, type TestSpecification, type Vitest } from "vitest/node";
import { affectsEveryTest, applyRules, quickIntegrationTests } from "./affected-test-rules.ts";

const usage = `pnpm test:affected [--list | --why TEST] [--base REF]
Runs the unit and quick integration tests that this branch's changes can break, including
uncommitted and untracked files. Suggests slow integration tests and Electron specs.
  --list       Print the tests without running them.
  --why TEST   Print why each chosen test whose path contains TEST was chosen. Runs nothing.
  --base REF   Compare with the point where this branch left REF. Default: main.`;

const maxSuggestions = 10;

const git = (root: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1024 ** 3,
    stdio: ["ignore", "pipe", "pipe"],
  });

/** What this checkout changed since it left the target branch. A rebase moves that point with it. */
export function changesSinceTarget(root: string, target: string) {
  const base = git(root, "merge-base", "HEAD", target).trim();
  const paths = (...args: string[]) =>
    git(root, ...args)
      .split("\0")
      .filter(Boolean);
  const files = new Set([
    // A rename counts as both of its paths, because either may appear in a rule.
    ...paths("diff", "--name-only", "--no-renames", "-z", base),
    ...paths("ls-files", "--others", "--exclude-standard", "-z"),
  ]);
  return {
    base,
    files: [...files].sort(),
    newerTargetCommits: Number(git(root, "rev-list", "--count", `HEAD..${target}`)),
  };
}

/** New or renamed package scripts leave every module alone; any other field may not. */
export function onlyScriptsChanged(before: string, after: string) {
  const rest = (source: string) => JSON.stringify({ ...JSON.parse(source), scripts: undefined });
  return rest(before) === rest(after);
}

/** Text that a person or a test can see: words in quotes, in JSX or in a test attribute. */
export function changedUiText(diff: string) {
  const found = new Set<string>();
  for (const line of diff.split("\n")) {
    if (!/^[-+](?![-+])/.test(line)) continue;
    for (const [, quoted, between, alone] of line.matchAll(
      /["'`]([^"'`\\]{4,80})["'`]|>([^<>{}]{4,80})<\/|^[-+]\s+([A-Z][\w ,.'’-]{3,80})$/g,
    )) {
      const text = (quoted ?? between ?? alone ?? "").trim();
      const code =
        /[/$]|^[@.]|^[a-z][\w-]*$|[a-z]-\[|:[a-z]|\b(flex|text|bg|border|size|min|max|[mp][xytblr]?|gap)-/;
      if (/[A-Za-z]{3}/.test(text) && !code.test(text)) found.add(text);
    }
    for (const [, value] of line.matchAll(/data-[a-z-]+="([\w-]{4,})"/g)) found.add(value!);
  }
  return [...found];
}

/** Specs that contain changed text, best match first. Text that few specs share counts for more. */
export function specsWithText(
  texts: string[],
  specs: { path: string; source: string }[],
  mostSpecs = 20,
) {
  const scores = new Map<string, { score: number; text: string }>();
  for (const text of texts) {
    const matches = specs.filter(({ source }) => source.includes(text));
    // Text in this many specs, such as "Cake", says nothing about which one is affected.
    if (matches.length > mostSpecs) continue;
    for (const { path } of matches) {
      const previous = scores.get(path);
      scores.set(path, {
        score: (previous?.score ?? 0) + 1 / matches.length,
        text: previous?.text ?? text,
      });
    }
  }
  return [...scores]
    .sort(([, a], [, b]) => b.score - a.score)
    .map(([path, { text }]) => ({ path, text }));
}

/** The shortest import path from a test, or a setup file it loads, to a changed file. */
function importChain(specification: TestSpecification, changed: Set<string>) {
  const { project, moduleId } = specification;
  const starts = [moduleId, ...project.config.setupFiles];
  let shortest: string[] | undefined;
  for (const { moduleGraph } of Object.values(project.vite.environments)) {
    const chains = starts.map((id) => [id]);
    const seen = new Set(starts);
    for (const chain of chains) {
      if (shortest && chain.length >= shortest.length) break;
      const id = chain.at(-1)!;
      if (changed.has(id.replace(/\?.*$/, ""))) {
        shortest = chain;
        break;
      }
      for (const imported of moduleGraph.getModuleById(id)?.importedModules ?? []) {
        if (!imported.id || seen.has(imported.id)) continue;
        seen.add(imported.id);
        chains.push([...chain, imported.id]);
      }
    }
  }
  return shortest;
}

async function select(
  root: string,
  config: string,
  related: string[] | undefined,
  options: CliOptions = {},
) {
  const vitest = await createVitest({
    root,
    config: resolve(root, config),
    watch: false,
    related: related?.map((path) => resolve(root, path)),
    // Vitest would run everything for any package.json, including one in a fixture.
    forceRerunTriggers: [],
    // Only the dev server provides this module, and no test loads it. Vitest treats a module it
    // cannot resolve as changed, so without this every selection would include 273 more files.
    alias: { "virtual:r-state-tree-inspector": "r-state-tree/devtools" },
    ...options,
  });
  const all = await vitest.globTestSpecifications();
  const chosen = await vitest.getRelevantTestSpecifications();
  chosen.sort((a, b) => a.moduleId.localeCompare(b.moduleId));
  return { vitest, chosen, total: all.length };
}

function printSuggestions(title: string, lines: string[], all: boolean) {
  if (lines.length === 0) return;
  const shown = all ? lines : lines.slice(0, maxSuggestions);
  console.log(`\n${title}`);
  for (const line of shown) console.log(`  ${line}`);
  if (shown.length < lines.length)
    console.log(`  and ${lines.length - shown.length} more; --list prints them all`);
}

function electronSuggestions(root: string, base: string, files: string[]) {
  const specs = globSync("tests/electron/**/*.spec.ts", { cwd: root }).map((path) => ({
    path,
    source: readFileSync(resolve(root, path), "utf8"),
  }));
  const diff = git(root, "diff", "--no-renames", "-U0", base, "--", "src");
  const edited = specs.filter(({ path }) => files.includes(path));
  const others = specs.filter(({ path }) => !files.includes(path));
  return [
    ...edited.map(({ path }) => `${path}: changed`),
    ...specsWithText(changedUiText(diff), others).map(
      ({ path, text }) => `${path}: contains changed text "${text}"`,
    ),
  ];
}

/** The changed file that makes every test run, if there is one. */
function everyTestCause(root: string, base: string, files: string[]) {
  const packageFile = "package.json";
  if (files.includes(packageFile)) {
    const before = git(root, "show", `${base}:${packageFile}`);
    if (!onlyScriptsChanged(before, readFileSync(resolve(root, packageFile), "utf8")))
      return packageFile;
  }
  return files.find((path) => affectsEveryTest.includes(path));
}

async function main() {
  const { values } = parseArgs({
    options: {
      list: { type: "boolean", default: false },
      why: { type: "string" },
      base: { type: "string", default: "main" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return console.log(usage);
  const { list, why } = values;
  const runs = !list && why === undefined;

  // As the `vitest` command does. Vite compiles for this environment.
  process.env.TEST = "true";
  process.env.VITEST = "true";
  process.env.NODE_ENV ??= "test";

  const root = resolve(import.meta.dirname, "..");
  const name = (path: string) => relative(root, path);
  const { base, files, newerTargetCommits } = changesSinceTarget(root, values.base);
  console.log(
    `${files.length} files changed since ${base.slice(0, 9)}, where this branch left ${values.base}.`,
  );
  if (newerTargetCommits > 0)
    console.log(
      `${values.base} has moved on (newer commits: ${newerTargetCommits}). That alone is no reason to rebase or to run this again.`,
    );
  if (files.length === 0) return;

  const everything = everyTestCause(root, base, files);
  const { added, consider } = applyRules(files);
  const related = everything ? undefined : [...files, ...added.keys()];
  const relatedPaths = new Set(related?.map((path) => resolve(root, path)));

  const reason = (specification: TestSpecification) => {
    if (everything) return `${everything} changed, which can affect every test`;
    const chain = importChain(specification, relatedPaths);
    if (!chain) return "the Vitest config changed, or a module this test imports cannot be loaded";
    const [, ...imports] = chain.map(name);
    const end = name(chain.at(-1)!.replace(/\?.*$/, ""));
    const cause = files.includes(end) ? "changed" : `depends on ${added.get(end)} by a rule`;
    return imports.length === 0 ? cause : `imports ${imports.join(" → ")}, which ${cause}`;
  };
  const report = async (kind: string, vitest: Vitest, chosen: TestSpecification[], of: number) => {
    const because = everything ? `, because ${everything} changed` : "";
    console.log(
      `${runs ? "Running" : "Chose"} ${chosen.length} of ${of} ${kind} test files${because}.`,
    );
    if (why !== undefined)
      for (const specification of chosen)
        if (name(specification.moduleId).includes(why))
          console.log(`  ${name(specification.moduleId)}: ${reason(specification)}`);
    if (list) for (const { moduleId } of chosen) console.log(`  ${name(moduleId)}`);
    if (runs && chosen.length > 0) await vitest.runTestSpecifications(chosen);
  };

  const unit = await select(root, "vitest.config.ts", related);
  await report("unit", unit.vitest, unit.chosen, unit.total);
  await unit.vitest.close();

  // The global setup builds the app, which the quick tests do not use.
  const integration = await select(root, "vitest.integration.config.ts", related, {
    globalSetup: [],
  });
  const quick = integration.chosen.filter(({ moduleId }) =>
    quickIntegrationTests.includes(name(moduleId)),
  );
  const slow = integration.chosen
    .filter((specification) => !quick.includes(specification))
    .map((specification) => ({
      path: name(specification.moduleId),
      distance: importChain(specification, relatedPaths)?.length ?? Infinity,
    }))
    .sort((a, b) => a.distance - b.distance);
  await report("integration", integration.vitest, quick, integration.total);
  await integration.vitest.close();
  if (why !== undefined) return;

  printSuggestions(
    `Integration tests that import what changed, but need a build or take long (${slow.length}, closest first); run one with pnpm test:integration FILE:`,
    slow.map(({ path }) => path),
    list,
  );
  printSuggestions(
    "Electron specs that may be affected; run one with pnpm test:electron:run FILE:",
    electronSuggestions(root, base, files),
    list,
  );
  printSuggestions("Also consider:", consider, list);
}

if (import.meta.main) await main();
