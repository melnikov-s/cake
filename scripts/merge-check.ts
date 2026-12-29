import { execFileSync } from "node:child_process";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { changesFor, type Changes } from "./affected-changes.ts";
import { quickIntegrationTests, type TestSuite } from "./affected-test-rules.ts";
import { chooseTests, openSuite } from "./affected-tests.ts";
import { recordSpecs, runSpecs, type SuiteResult } from "./electron-check.ts";
import { planCheck, takeFailureNote, type SuitePlan } from "./merge-check-plan.ts";
import { chooseSpecs, electronSpecs } from "./used-code/choose-specs.ts";

const usage = `pnpm test:merge [app] [integration] [e2e] [--all] [--record] [--list] [--base REF]
Runs the tests of these suites that the changes since REF can break. Without a suite: app and
integration. Without any change it runs all of their tests. \`pnpm check:merge\` checks format, lint
and types first.
  --all        Run every test.
  --record     Run every test of every suite, and record which code the end-to-end tests use. Later
               checks choose end-to-end tests by the recording. \`pnpm check:main\` includes this.
  --list       Print the tests without running them.
  --base REF   Compare with the point where this branch left REF. Default: main.`;

const suiteNames: Record<TestSuite, string> = {
  app: "App tests",
  integration: "Integration tests",
  electron: "End-to-end tests",
};
const suiteArguments = new Map<string, TestSuite>([
  ["app", "app"],
  ["integration", "integration"],
  ["e2e", "electron"],
]);

/** The files of a suite that a plan chose, and how to run them. */
interface Selection {
  readonly chosen: readonly string[];
  readonly total: number;
  readonly because: string | undefined;
  readonly run: () => Promise<SuiteResult>;
  readonly close: () => Promise<void>;
}

async function selectVitest(
  changes: Changes,
  suite: "app" | "integration",
  plan: SuitePlan,
): Promise<Selection> {
  const { root } = changes;
  const file = ({ moduleId }: { readonly moduleId: string }) => relative(root, moduleId);
  // The global setup builds the app, which the quick tests do not use.
  const quick = plan.run === "files" && plan.files.every((f) => quickIntegrationTests.includes(f));
  const affected = plan.run === "affected" ? await chooseTests(changes, suite) : undefined;
  const vitest =
    affected?.vitest ?? (await openSuite(root, suite, undefined, quick ? { globalSetup: [] } : {}));
  const all = await vitest.globTestSpecifications();
  const chosen =
    affected?.chosen ??
    (plan.run === "files" ? all.filter((test) => plan.files.includes(file(test))) : all);
  return {
    chosen: [...new Set(chosen.map(file))],
    total: new Set(all.map(file)).size,
    because: plan.run === "affected" ? affected?.because : plan.because,
    run: async () => {
      const { testModules, unhandledErrors } = await vitest.runTestSpecifications([...chosen]);
      const failed = testModules.filter((module) => !module.ok()).map(file);
      return {
        passed: failed.length === 0 && unhandledErrors.length === 0,
        failed: unhandledErrors.length > 0 ? [] : [...new Set(failed)].sort(),
      };
    },
    close: () => vitest.close(),
  };
}

async function selectSpecs(
  changes: Changes,
  plan: SuitePlan,
  run: (specs: readonly string[]) => Promise<SuiteResult>,
): Promise<Selection> {
  const all = electronSpecs(changes.root);
  const affected = plan.run === "affected" ? await chooseSpecs(changes) : undefined;
  const chosen = affected
    ? [...affected.chosen.keys()].sort()
    : plan.run === "files"
      ? all.filter((spec) => plan.files.includes(spec))
      : all;
  return {
    chosen,
    total: all.length,
    because: plan.run === "affected" ? affected?.because : plan.because,
    run: () => run(chosen),
    close: async () => {},
  };
}

function describe(suite: TestSuite, { chosen, total, because }: Selection) {
  const count =
    chosen.length === total ? `all ${total} files` : `${chosen.length} of ${total} files`;
  return `${suiteNames[suite]}: ${count}${because ? `, because ${because}` : ""}.`;
}

const git = (root: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      all: { type: "boolean", default: false },
      record: { type: "boolean", default: false },
      list: { type: "boolean", default: false },
      base: { type: "string", default: "main" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return console.log(usage);
  const { list, record } = values;
  const unknown = positionals.find((name) => !suiteArguments.has(name));
  if (unknown !== undefined) throw new Error(`There is no suite "${unknown}".\n${usage}`);
  const names = record
    ? [...suiteArguments.keys()]
    : positionals.length > 0
      ? positionals
      : ["app", "integration"];
  const suites = [...suiteArguments].flatMap(([name, suite]) =>
    names.includes(name) ? [suite] : [],
  );
  const root = resolve(import.meta.dirname, "..");
  if (record && !list && git(root, "status", "--porcelain") !== "")
    throw new Error("Commit your changes first: a recording belongs to exactly one commit.");

  const note = takeFailureNote();
  // Opening a Vitest suite sets variables that the build and Playwright must not get.
  const env = { ...process.env };
  const changes = changesFor(root, values.base);
  const { base, files } = changes;
  console.log(
    `${files.length} files changed since ${base.slice(0, 9)}, where this branch left ${values.base}.`,
  );
  const plans = planCheck({
    suites,
    changed: files.length > 0,
    all: values.all || record,
    retry: note.retry,
  });

  const runElectron = (specs: readonly string[]) =>
    record && !note.retry
      ? recordSpecs(root, git(root, "rev-parse", "HEAD"), specs, env)
      : runSpecs(root, specs, env);
  const failures: { suite: TestSuite; files: readonly string[] }[] = [];
  // All suites, also after one failed: a retry runs only what failed, and nothing else after it.
  for (const plan of plans) {
    const { suite } = plan;
    const selection =
      suite === "electron"
        ? await selectSpecs(changes, plan, runElectron)
        : await selectVitest(changes, suite, plan);
    try {
      const { chosen } = selection;
      if (plan.run === "files") {
        const missing = plan.files.filter((file) => !chosen.includes(file));
        if (missing.length > 0)
          throw new Error(`These tests failed before and do not exist: ${missing.join(", ")}`);
      }
      console.log(describe(suite, selection));
      if (list) for (const file of chosen) console.log(`  ${file}`);
      if (list || chosen.length === 0) continue;
      const result = await selection.run();
      if (!result.passed) failures.push({ suite, files: result.failed });
    } finally {
      await selection.close();
    }
  }
  if (failures.length === 0) return;
  process.exitCode = 1;
  for (const { suite, files } of failures)
    console.log(`${suiteNames[suite]} failed: ${files.join(", ") || "see above"}.`);
  // Without a note Cake retries nothing, which is right if some failure belongs to no test.
  if (failures.every(({ files }) => files.length > 0))
    note.write(failures.flatMap(({ files }) => files));
}

await main();
