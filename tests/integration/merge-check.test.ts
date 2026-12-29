import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";

/** The real check command in a small repository, as the merge queue starts it. */
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cake-merge-check-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const cake = resolve(import.meta.dirname, "../..");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const commit = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    git("add", ".");
    git("commit", "--no-gpg-sign", "-qm", "Change");
  };
  const config = (suite: string) =>
    `import QuietReporter from "./scripts/vitest-quiet-reporter.ts";
     export default { test: { include: ["tests/${suite}/**/*.test.ts"], reporters: [new QuietReporter()] } };`;
  const testOf = (path: string, value: string) =>
    `import { expect, it } from "vitest"; import { value } from "${path}";
     it("works", () => expect(value).toBe("${value}"));`;
  git("init", "-q", "-b", "main");
  symlinkSync(join(cake, "node_modules"), join(root, "node_modules"));
  cpSync(join(cake, "scripts"), join(root, "scripts"), { recursive: true });
  commit({
    ".gitignore": "node_modules\nnote\n",
    "package.json": '{ "type": "module" }',
    "vitest.config.ts": config("app"),
    "vitest.integration.config.ts": config("integration"),
    "src/a.ts": 'export const value = "a";',
    "src/b.ts": 'export const value = "b";',
    "tests/app/a.test.ts": testOf("../../src/a", "a"),
    "tests/app/b.test.ts": testOf("../../src/b", "b"),
    "tests/integration/a.test.ts": testOf("../../src/a", "a"),
    // It starts a program, and imports nothing of it.
    "tests/integration/program.test.ts": `import { execFileSync } from "node:child_process";
     import { expect, it } from "vitest";
     it("works", () => expect(String(execFileSync("node", ["tests/program.ts"]))).toBe("b\\n"));`,
    "tests/program.ts": 'import { value } from "../src/b.ts"; console.log(value);',
  });
  const note = join(root, "note");
  /** Undefined runs it outside the merge queue. */
  const check = (failure?: string) => {
    if (failure !== undefined) writeFileSync(note, failure);
    const env = { ...process.env, CAKE_MERGE_CHECK_FAILURE: failure === undefined ? "" : note };
    if (failure === undefined) Reflect.deleteProperty(env, "CAKE_MERGE_CHECK_FAILURE");
    const { status, stdout, stderr } = spawnSync("node", ["scripts/merge-check.ts"], {
      cwd: root,
      encoding: "utf8",
      env,
    });
    const chosen = `${stdout}${stderr}`.match(/^(App|Integration) tests: .*$/gm) ?? [];
    return {
      passed: status === 0,
      chosen,
      note: failure === undefined ? "" : readFileSync(note, "utf8"),
    };
  };
  return { git, commit, check };
}

it("runs the tests that a batch can break, also through a program that a test starts", () => {
  const { git, commit, check } = setup();
  git("switch", "-qc", "batch");
  commit({ "src/b.ts": 'export const value = "b"; // the same' });
  expect(check("")).toMatchObject({
    passed: true,
    chosen: ["App tests: 1 of 2 files.", "Integration tests: 1 of 2 files."],
  });
  commit({ "src/b.ts": 'export const value = "broken";' });
  const failed = check("");
  // The first suite that fails ends the check.
  expect(failed).toEqual({
    passed: false,
    chosen: ["App tests: 1 of 2 files."],
    note: JSON.stringify({ suite: "app", files: ["tests/app/b.test.ts"] }),
  });

  // Main alone has no changes, and passes the test that failed: the batch is to blame.
  const only = "App tests: 1 of 2 files, because they failed in this batch.";
  git("switch", "-q", "main");
  expect(check(failed.note)).toMatchObject({ passed: true, chosen: [only] });
  // If it fails there too, main is broken.
  commit({ "src/b.ts": 'export const value = "broken";' });
  expect(check(failed.note)).toMatchObject({ passed: false, chosen: [only] });
}, 120_000);

it("runs everything after a change to something that the setup of every test imports", () => {
  const { git, commit, check } = setup();
  const setupFile = 'import { reports } from "../src/reports.ts"; void reports;';
  const config = (suite: string) =>
    `import QuietReporter from "./scripts/vitest-quiet-reporter.ts";
     export default { test: { include: ["tests/${suite}/**/*.test.ts"],
       setupFiles: ["./tests/setup.ts"], reporters: [new QuietReporter()] } };`;
  commit({
    "src/reports.ts": "export const reports = 1;",
    "tests/setup.ts": setupFile,
    "vitest.config.ts": config("app"),
    "vitest.integration.config.ts": config("integration"),
  });
  git("switch", "-qc", "batch");
  commit({ "src/reports.ts": "export const reports = 2;" });
  const because = "because the setup of every test uses src/reports.ts, which changed";
  expect(check("")).toMatchObject({
    passed: true,
    chosen: [`App tests: all 2 files, ${because}.`, `Integration tests: all 2 files, ${because}.`],
  });
}, 120_000);

it("runs everything after a change to shared setup, and on main outside the merge queue", () => {
  const { git, commit, check } = setup();
  const all = (because: string) => [
    `App tests: all 2 files, because ${because}.`,
    `Integration tests: all 2 files, because ${because}.`,
  ];
  expect(check()).toMatchObject({
    passed: true,
    chosen: all("nothing changed, so nothing says which to choose"),
  });
  git("switch", "-qc", "batch");
  commit({ "package.json": '{ "type": "module", "dependencies": {} }' });
  expect(check("")).toMatchObject({ passed: true, chosen: all("package.json changed") });
}, 120_000);
