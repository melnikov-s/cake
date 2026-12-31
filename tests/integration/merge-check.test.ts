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
  /** As the merge queue starts it. A retry gets the note that the last run left. */
  const check = (...args: ("retry" | "app" | "integration")[]) => {
    const retry = args.includes("retry");
    if (!retry) writeFileSync(note, "");
    const { status, stdout, stderr } = spawnSync(
      "node",
      ["scripts/merge-check.ts", ...args.filter((arg) => arg !== "retry")],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          // This suite can itself be part of a merge check.
          CAKE_MERGE_CHECK: undefined,
          CAKE_MERGE_CHECK_FAILURE: note,
          CAKE_MERGE_CHECK_RETRY: retry ? "1" : "",
        },
      },
    );
    const output = `${stdout}${stderr}`;
    return {
      passed: status === 0,
      chosen: output.match(/^(App|Integration) tests: .*$/gm) ?? [],
      failed: output.match(/^ *FAIL .*$/gm)?.map((line) => line.trim()) ?? [],
      note: readFileSync(note, "utf8"),
    };
  };
  return { root, git, commit, check };
}

it("runs the tests that a batch can break, also through a program that a test starts", () => {
  const { git, commit, check } = setup();
  git("switch", "-qc", "batch");
  commit({ "src/b.ts": 'export const value = "b"; // the same' });
  const app = "App tests: 1 of 2 files.";
  const integration = "Integration tests: 1 of 2 files.";
  expect(check()).toEqual({ passed: true, chosen: [app, integration], failed: [], note: "" });
  // Each suite can be a step of the check command.
  expect(check("integration")).toMatchObject({ passed: true, chosen: [integration] });
}, 120_000);

it("distributes the regular Electron files once across Linux shards, except those run on the Mac", () => {
  const { root, commit } = setup();
  const spec = (name: string) => `tests/electron/${name}.spec.ts`;
  const regular = [
    "a.smoke",
    "b.smoke",
    "session-switching.performance",
    "transcript-follow.smoke",
  ].map(spec);
  // Document navigation and branch diffs inspect real Monaco content. Like
  // keep-awake, they must stay covered even without the prerequisite on Linux.
  const mac = ["keep-awake.smoke", "document-links.smoke", "changeset-branch-point-diff.smoke"].map(
    spec,
  );
  const separate = [
    "screen-capture-native-mode.smoke",
    "user-performance",
    "session-churn.performance",
  ].map(spec);
  commit(Object.fromEntries([...regular, ...mac, ...separate].map((file) => [file, ""])));
  const list = (...args: string[]) =>
    execFileSync("node", ["scripts/merge-check.ts", "e2e", "--all", "--list", ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, CAKE_MERGE_CHECK_RETRY: "" },
    })
      .split("\n")
      .filter((line) => line.startsWith("  tests/"))
      .map((line) => line.trim());
  expect(list().sort()).toEqual([...regular, ...mac].sort());
  const first = list("--shard", "1/2");
  const second = list("--shard", "2/2");
  expect(first.length).toBeGreaterThan(0);
  expect(second.length).toBeGreaterThan(0);
  expect([...first, ...second].sort()).toEqual(regular.sort());
  expect(list("--macos").sort()).toEqual([...mac, spec("transcript-follow.smoke")].sort());
});

it("names every failed test file, and runs only those again", () => {
  const { root, git, commit, check } = setup();
  git("switch", "-qc", "batch");
  commit({
    "src/b.ts": 'export const value = "broken";',
    "tests/app/a.test.ts": `import { expect, it } from "vitest";
      it("hides the queue", () => expect(Object.keys(process.env).filter((name) => name.startsWith("CAKE_MERGE_CHECK"))).toEqual([]));`,
  });
  const failed = check();
  expect(failed).toMatchObject({
    passed: false,
    // Also the second suite, because a retry of the step runs nothing but what failed.
    chosen: [
      "App tests: all 2 files, because each uses a changed file.",
      "Integration tests: 1 of 2 files.",
    ],
    failed: ["FAIL tests/app/b.test.ts > works", "FAIL tests/integration/program.test.ts > works"],
    note: "tests/app/b.test.ts\ntests/integration/program.test.ts\n",
  });
  const chosen = [
    "App tests: 1 of 2 files, because only these failed before.",
    "Integration tests: 1 of 2 files, because only these failed before.",
  ];
  expect(check("retry")).toMatchObject({ passed: false, chosen, note: failed.note });
  // As if they had failed by chance.
  writeFileSync(join(root, "src/b.ts"), 'export const value = "b";');
  expect(check("retry")).toMatchObject({ passed: true, chosen });

  for (const text of ["", "tests/app/gone.test.ts\n"]) {
    writeFileSync(join(root, "note"), text);
    expect(check("retry")).toMatchObject({ passed: false, chosen: [] });
  }
}, 120_000);

it("names no test if something else failed too, so that Cake retries nothing", () => {
  const { git, commit, check } = setup();
  git("switch", "-qc", "batch");
  commit({
    "src/b.ts": 'export const value = "broken";',
    "tests/app/late.test.ts": `import { it } from "vitest"; import "../../src/b";
      it("leaves an error behind", () => { setTimeout(() => { throw new Error("late"); }); });
      it("waits", () => new Promise((done) => setTimeout(done, 50)));`,
  });
  expect(check("app")).toMatchObject({ passed: false, note: "" });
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
  expect(check()).toMatchObject({
    passed: true,
    chosen: [`App tests: all 2 files, ${because}.`, `Integration tests: all 2 files, ${because}.`],
  });
}, 120_000);

it("runs everything after a change to shared setup, and without any change", () => {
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
  expect(check()).toMatchObject({ passed: true, chosen: all("package.json changed") });
}, 120_000);
