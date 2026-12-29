import { execFileSync } from "node:child_process";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { changesFor, type Changes } from "./affected-changes.ts";
import { quickIntegrationTests, type TestSuite } from "./affected-test-rules.ts";
import { chooseTests, openSuite } from "./affected-tests.ts";
import { recordSpecs, runSpecs, type SuiteResult } from "./electron-check.ts";
import { planCheck, takeFailureNote, type SuitePlan } from "./merge-check-plan.ts";
import { chooseSpecs, electronSpecs } from "./used-code/choose-specs.ts";

const usage = `pnpm test:merge [--e2e] [--all] [--record] [--list] [--base REF]
Runs the app and integration tests that the changes since REF can break. Without any change it runs
all of them. \`pnpm check:merge\` checks format, lint and types first.
  --e2e        Also run the end-to-end tests that the changes can break.
  --all        Run every test, also after one fails.
  --record     Run every test, also the end-to-end tests, and record which code those use. Later
               checks choose end-to-end tests by the recording. \`pnpm check:main\` includes this.
  --list       Print the tests without running them.
  --base REF   Compare with the point where this branch left REF. Default: main.`;

const suiteNames: Record<TestSuite, string> = {
  app: "App tests",
  integration: "Integration tests",
  electron: "End-to-end tests",
};

/** The files of a suite that a plan chose, and how to run some of them. */
interface Selection {
  readonly chosen: readonly string[];
  readonly total: number;
  readonly because: string | undefined;
  readonly run: (files: readonly string[]) => Promise<SuiteResult>;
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
    run: async (files) => {
      const { testModules, unhandledErrors } = await vitest.runTestSpecifications(
        chosen.filter((test) => files.includes(file(test))),
      );
      const failed = testModules.filter((module) => !module.ok()).map(file);
      return {
        passed: failed.length === 0 && unhandledErrors.length === 0,
        failed: [...new Set(failed)].sort(),
      };
    },
    close: () => vitest.close(),
  };
}

async function selectSpecs(
  changes: Changes,
  plan: SuitePlan,
  run: Selection["run"],
): Promise<Selection> {
  const all = electronSpecs(changes.root);
  const close = async () => {};
  if (plan.run === "affected") {
    const { chosen, total, because } = await chooseSpecs(changes);
    return { chosen: [...chosen.keys()].sort(), total, because, run, close };
  }
  const chosen = plan.run === "files" ? all.filter((spec) => plan.files.includes(spec)) : all;
  return { chosen, total: all.length, because: plan.because, run, close };
}

function describe(suite: TestSuite, { chosen, total, because }: Selection) {
  const count =
    chosen.length === total ? `all ${total} files` : `${chosen.length} of ${total} files`;
  return `${suiteNames[suite]}: ${count}${because ? `, because ${because}` : ""}.`;
}

const git = (root: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

async function main() {
  const { values } = parseArgs({
    options: {
      e2e: { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      record: { type: "boolean", default: false },
      list: { type: "boolean", default: false },
      base: { type: "string", default: "main" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return console.log(usage);
  const { list, record } = values;
  const all = values.all || record;
  const root = resolve(import.meta.dirname, "..");
  if (record && !list && git(root, "status", "--porcelain") !== "")
    throw new Error("Commit your changes first: a recording belongs to exactly one commit.");

  const suites: TestSuite[] = ["app", "integration"];
  if (values.e2e || record) suites.push("electron");
  const note = takeFailureNote(suites);
  // Opening a Vitest suite sets variables that the build and Playwright must not get.
  const env = { ...process.env };
  const changes = changesFor(root, values.base);
  const { base, files } = changes;
  console.log(
    `${files.length} files changed since ${base.slice(0, 9)}, where this branch left ${values.base}.`,
  );
  const plans = planCheck({ suites, changed: files.length > 0, all, known: note.known });
  if (plans.length === 0)
    return console.log("No tests: nothing changed here, and the batch failed before its tests.");

  const runElectron = (specs: readonly string[]) =>
    record
      ? recordSpecs(root, git(root, "rev-parse", "HEAD"), specs, env)
      : runSpecs(root, specs, env);
  const passed = new Set<string>();
  const failures: string[] = [];
  for (const plan of plans) {
    const { suite } = plan;
    // If the check ends while it chooses, main alone has to run the whole suite.
    if (!list && failures.length === 0) note.write({ suite });
    const selection =
      suite === "electron"
        ? await selectSpecs(changes, plan, runElectron)
        : await selectVitest(changes, suite, plan);
    try {
      console.log(describe(suite, selection));
      if (list) {
        for (const file of selection.chosen) console.log(`  ${file}`);
        continue;
      }
      const chosen = selection.chosen.filter((file) => !passed.has(file));
      if (chosen.length === 0) continue;
      if (failures.length === 0) note.write({ suite, files: chosen });
      const result = await selection.run(chosen);
      if (result.passed) {
        for (const file of chosen) passed.add(file);
        continue;
      }
      if (failures.length === 0 && result.failed.length > 0)
        note.write({ suite, files: result.failed });
      failures.push(`${suiteNames[suite]} failed: ${result.failed.join(", ") || "see above"}.`);
      if (!all) break;
    } finally {
      await selection.close();
    }
  }
  for (const failure of failures) console.log(failure);
  if (failures.length > 0) process.exitCode = 1;
}

await main();
