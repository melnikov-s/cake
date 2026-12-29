import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createVitest, type CliOptions, type TestSpecification } from "vitest/node";
import { changesFor, everythingCause, type Changes } from "./affected-changes.ts";
import { brokenImports, filesUsedBy, wayToChange } from "./affected-programs.ts";
import { quickIntegrationTests, type TestSuite } from "./affected-test-rules.ts";
import { chooseSpecs } from "./used-code/choose-specs.ts";

const usage = `pnpm test:affected [--list | --why TEST] [--base REF]
Runs the unit and quick integration tests that this branch's changes can break, including
uncommitted and untracked files. Suggests slow integration tests and Electron specs.
  --list       Print the tests without running them.
  --why TEST   Print why each chosen test whose path contains TEST was chosen. Runs nothing.
  --base REF   Compare with the point where this branch left REF. Default: main.`;

const maxSuggestions = 10;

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

type VitestSuite = Exclude<TestSuite, "electron">;
const suiteConfigs: Record<VitestSuite, string> = {
  app: "vitest.config.ts",
  integration: "vitest.integration.config.ts",
};

/** Vitest as the command line starts it. `related` limits it to tests that import these files. */
export function openSuite(
  root: string,
  suite: VitestSuite,
  related?: string[],
  options: CliOptions = {},
) {
  // Vite compiles for this environment.
  process.env.TEST = "true";
  process.env.VITEST = "true";
  process.env.NODE_ENV ??= "test";
  return createVitest({
    root,
    config: resolve(root, suiteConfigs[suite]),
    watch: false,
    related: related?.map((path) => resolve(root, path)),
    // Vitest would run everything for any package.json, including one in a fixture.
    forceRerunTriggers: [],
    // Only the dev server provides this module, and no test loads it. Vitest treats a module it
    // cannot resolve as changed, so without this every selection would include 273 more files.
    alias: { "virtual:r-state-tree-inspector": "r-state-tree/devtools" },
    ...options,
  });
}

/**
 * The tests of a suite that the changes can break. `because` says why all of them run.
 * `ways` has the way from a test to a change that no import shows: an integration test
 * bundles or starts the server, the browser client or a backend of its own.
 */
export async function chooseTests(changes: Changes, suite: VitestSuite, options: CliOptions = {}) {
  const { root, base, files, added } = changes;
  const cause = files.length > 0 ? everythingCause(root, base, suite, files) : undefined;
  let because = cause && `${cause} changed`;
  const related = cause ? undefined : [...files, ...added.keys()];
  const vitest = await openSuite(root, suite, related, options);
  const all = await vitest.globTestSpecifications();
  const relevant = new Set(
    (await vitest.getRelevantTestSpecifications()).map(({ moduleId }) => moduleId),
  );
  const ways = new Map<string, string[]>();
  if (related && suite === "integration") {
    const used = await filesUsedBy(
      root,
      all.map(({ moduleId }) => relative(root, moduleId)),
    );
    if (!used) because = brokenImports;
    for (const [test, { files }] of used ?? []) {
      const way = wayToChange(root, files, related);
      if (way) ways.set(test, way);
    }
  }
  if (related && !because && relevant.size === new Set(all.map((test) => test.moduleId)).size) {
    // Vitest counts what the setup file imports as a part of every test.
    const setup = (await filesUsedBy(root, ["tests/setup.ts"]))?.get("tests/setup.ts");
    const way = setup && wayToChange(root, setup.files, related);
    because = way
      ? `the setup of every test uses ${way.join(" → ")}, which changed`
      : "each uses a changed file";
  }
  const chosen = all
    .filter(
      ({ moduleId }) => because || relevant.has(moduleId) || ways.has(relative(root, moduleId)),
    )
    .sort((a, b) => a.moduleId.localeCompare(b.moduleId));
  return { vitest, chosen, total: all.length, because, ways };
}

function printSuggestions(title: string, lines: string[], all: boolean) {
  if (lines.length === 0) return;
  const shown = all ? lines : lines.slice(0, maxSuggestions);
  console.log(`\n${title}`);
  for (const line of shown) console.log(`  ${line}`);
  if (shown.length < lines.length)
    console.log(`  and ${lines.length - shown.length} more; --list prints them all`);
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

  const root = resolve(import.meta.dirname, "..");
  const name = (path: string) => relative(root, path);
  const changes = changesFor(root, values.base);
  const { base, files, newerTargetCommits, added, consider } = changes;
  console.log(
    `${files.length} files changed since ${base.slice(0, 9)}, where this branch left ${values.base}.`,
  );
  if (newerTargetCommits > 0)
    console.log(
      `${values.base} has moved on (newer commits: ${newerTargetCommits}). That alone is no reason to rebase or to run this again.`,
    );
  if (files.length === 0) return;

  const relatedPaths = new Set([...files, ...added.keys()].map((path) => resolve(root, path)));
  type Choice = Awaited<ReturnType<typeof chooseTests>>;

  const reason = (specification: TestSpecification, { because, ways }: Choice) => {
    if (because) return `every test runs, because ${because}`;
    const chain = importChain(specification, relatedPaths);
    const way = ways.get(name(specification.moduleId));
    if (!chain && way)
      return way.length === 1 ? "changed" : `uses ${way.join(" → ")}, which changed`;
    if (!chain) return "the Vitest config changed, or a module this test imports cannot be loaded";
    const [, ...imports] = chain.map(name);
    const end = name(chain.at(-1)!.replace(/\?.*$/, ""));
    const cause = files.includes(end) ? "changed" : `depends on ${added.get(end)} by a rule`;
    return imports.length === 0 ? cause : `imports ${imports.join(" → ")}, which ${cause}`;
  };
  const report = async (kind: string, choice: Choice, chosen: TestSpecification[]) => {
    const { vitest, total, because } = choice;
    console.log(
      `${runs ? "Running" : "Chose"} ${chosen.length} of ${total} ${kind} test files${because ? `, because ${because}` : ""}.`,
    );
    if (why !== undefined)
      for (const specification of chosen)
        if (name(specification.moduleId).includes(why))
          console.log(`  ${name(specification.moduleId)}: ${reason(specification, choice)}`);
    if (list) for (const { moduleId } of chosen) console.log(`  ${name(moduleId)}`);
    if (runs && chosen.length > 0) await vitest.runTestSpecifications(chosen);
  };

  const unit = await chooseTests(changes, "app");
  await report("unit", unit, unit.chosen);
  await unit.vitest.close();

  // The global setup builds the app, which the quick tests do not use.
  const integration = await chooseTests(changes, "integration", { globalSetup: [] });
  const quick = integration.chosen.filter(({ moduleId }) =>
    quickIntegrationTests.includes(name(moduleId)),
  );
  const slow = integration.chosen
    .filter((specification) => !quick.includes(specification))
    .map((specification) => ({
      path: name(specification.moduleId),
      distance:
        importChain(specification, relatedPaths)?.length ??
        integration.ways.get(name(specification.moduleId))?.length ??
        Infinity,
    }))
    .sort((a, b) => a.distance - b.distance);
  await report("integration", integration, quick);
  await integration.vitest.close();
  if (why !== undefined) return;

  printSuggestions(
    `Integration tests that use what changed, but need a build or take long (${slow.length}, closest first); run one with pnpm test:integration FILE:`,
    slow.map(({ path }) => path),
    list,
  );
  const specs = await chooseSpecs(changes);
  const allSpecs = specs.because
    ? [`all ${specs.total}, because ${specs.because}`]
    : [...specs.chosen].map(([spec, reason]) => `${spec}: ${reason}`);
  printSuggestions(
    `Electron specs that may be affected (${specs.chosen.size} of ${specs.total}); run one with pnpm test:electron:run FILE:`,
    allSpecs,
    list,
  );
  printSuggestions("Also consider:", consider, list);
}

if (import.meta.main) await main();
