import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { changesFor } from "../../scripts/affected-changes";
import { readReport } from "../../scripts/electron-check";
import { SourceCode } from "../../scripts/used-code/changed-code";
import { chooseSpecs } from "../../scripts/used-code/choose-specs";
import { instrument } from "../../scripts/used-code/instrument";
import { combineRecording, saveRecording } from "../../scripts/used-code/recording";

const spec = (name: string) => `tests/electron/${name}.smoke.spec.ts`;
const app = `import { editor } from "./editor";
import { limit } from "./limits";
export function start() {
  return "started";
}
export function openEditor() {
  return editor();
}
export function openList() {
  void import("./frame.css?raw");
  return [limit];
}
export function drawDiagram() {
  return new Worker(new URL("./diagram.worker.ts", import.meta.url));
}
`;
const files = {
  "package.json": "{}",
  "src/app.ts": app,
  "src/editor.ts": "export const editor = () => {\n  return 1;\n};\n",
  "src/limits.ts": "export const limit = 10;\nexport const unused = 1;\n",
  "src/diagram.worker.ts": 'import { layout } from "./layout";\nonmessage = () => layout();\n',
  "src/layout.ts": "export function layout() {\n  return 1;\n}\n",
  "src/unopened.ts": "export function unopened() {\n  return 1;\n}\n",
  "src/styles.css": "a { color: red }",
  "src/frame.css": "a { color: red }",
  "src/field.ts": "export const field = 1;\n",
  "src/seed.ts": "export const seed = 1;\n",
  "tests/fixtures/agent.ts": "export const agent = 1;\n",
  "tests/electron/page.tsx": 'import { field } from "../../src/field"; void field;\n',
  "tests/fixtures/prepare.ts": 'import { seed } from "../../src/seed"; void seed;\n',
  [spec("session")]: 'import { agent } from "../fixtures/agent"; void agent;\n',
  [spec("editor")]: "// Opens the editor\n",
  [spec("list")]: 'spawn("node", ["tests/fixtures/prepare.ts"]); // Opens the list\n',
  [spec("diagram")]: "// Draws a diagram\n",
  [spec("other")]: 'getByText("Close the window"); bundle("tests/electron/page.tsx");\n',
};
/** What each spec calls, by the name of the function. Every one of them starts the app. */
const calls: Record<string, [file: string, name: string][]> = {
  session: [],
  editor: [
    ["src/app.ts", "openEditor"],
    ["src/editor.ts", "editor"],
  ],
  list: [["src/app.ts", "openList"]],
  diagram: [["src/app.ts", "drawDiagram"]],
  other: [],
};

/** A repository whose specs were recorded at its first commit, and a branch of it. */
function setup({ record = Object.keys(calls), recordedAt = Date.now() } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "choose-specs-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  /** Null deletes a file. */
  const commit = (changes: Record<string, string | null>) => {
    for (const [path, text] of Object.entries(changes)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      if (text === null) rmSync(join(root, path));
      else writeFileSync(join(root, path), text);
    }
    git("add", "-A");
    git("commit", "--no-gpg-sign", "-qm", "Change");
  };
  git("init", "-q", "-b", "main");
  commit(files);

  const directory = join(root, ".git/used");
  mkdirSync(directory);
  for (const [name, used] of Object.entries(calls))
    for (const [file, called] of [["src/app.ts", "start"] as const, ...used]) {
      const code = new SourceCode(file, readFileSync(join(root, file), "utf8"));
      const index = code.functions.findIndex(
        ({ start }) => code.statementAt(start)?.names[0] === called,
      );
      appendFileSync(join(directory, `${name}.smoke.spec.ts.used`), `${file}#${index}\n`);
    }
  const recording = combineRecording(directory, {
    commit: git("rev-parse", "HEAD"),
    passed: record.map(spec),
  });
  const path = saveRecording(root, {
    ...recording,
    recordedAt: new Date(recordedAt).toISOString(),
  });
  git("switch", "-qc", "batch");
  /** The names of the chosen specs, or why all of them were chosen. */
  const choose = async (changes: Record<string, string | null> = {}) => {
    if (Object.keys(changes).length > 0) commit(changes);
    const { chosen, total, because } = await chooseSpecs(changesFor(root, "main"));
    if (because) {
      expect(chosen.size).toBe(total);
      return because;
    }
    return [...chosen.keys()].map((name) => name.slice(15, -14)).sort();
  };
  return { root, git, commit, choose, path };
}

it.each<[string, Record<string, string | null>, string[]]>([
  [
    "a function that some specs call",
    { "src/editor.ts": files["src/editor.ts"].replace("1", "2") },
    ["editor"],
  ],
  [
    "a constant, through the function that uses it",
    { "src/limits.ts": files["src/limits.ts"].replace("10", "20") },
    ["list"],
  ],
  [
    "a constant that nothing uses",
    { "src/limits.ts": files["src/limits.ts"].replace("unused = 1", "unused = 2") },
    [],
  ],
  ["only a comment", { "src/editor.ts": `// Note\n${files["src/editor.ts"]}` }, []],
  [
    "code that every spec runs, which chooses the basic ones",
    { "src/app.ts": app.replace('"started"', '"ready"') },
    ["session"],
  ],
  [
    "code that no spec reached",
    { "src/unopened.ts": files["src/unopened.ts"].replace("1", "2") },
    [],
  ],
  [
    "a module that a web worker uses, which the recording does not see",
    { "src/layout.ts": files["src/layout.ts"].replace("1", "2") },
    ["diagram"],
  ],
  [
    "a new file, through the code that now uses it",
    {
      "src/new.ts": "export const made = () => 1;\n",
      "src/editor.ts":
        'import { made } from "./new";\nexport const editor = () => {\n  return made();\n};\n',
    },
    ["editor"],
  ],
  [
    "a moved file",
    {
      "src/editor.ts": null,
      "src/text/editor.ts": files["src/editor.ts"],
      "src/app.ts": app.replace("./editor", "./text/editor"),
    },
    ["editor"],
  ],
  ["a deleted file", { "src/editor.ts": null }, ["editor"]],
  ["a stylesheet that is loaded as text", { "src/frame.css": "a { color: blue }" }, ["list"]],
  [
    "a file that a spec imports",
    { "tests/fixtures/agent.ts": "export const agent = 2;\n" },
    ["session"],
  ],
  [
    "code in a page that a spec bundles itself",
    { "src/field.ts": "export const field = 2;\n" },
    ["other"],
  ],
  [
    "code that a test program only uses to prepare data",
    { "src/seed.ts": "export const seed = 2;\n" },
    [],
  ],
  ["the spec itself", { [spec("list")]: "// Opens a list\n" }, ["list"]],
  ["a new spec", { [spec("new")]: "// New\n" }, ["new"]],
  [
    "text that a spec looks for",
    { "src/button.ts": 'export const label = "Close the window";\n' },
    ["other"],
  ],
  ["documentation and unit tests", { "docs/a.md": "a", "tests/app/a.test.ts": "1" }, []],
])("chooses by %s", async (_name, changes, expected) => {
  expect(await setup().choose(changes)).toEqual(expected);
});

it("finds the recorded functions again after other work landed on main", async () => {
  const { git, commit, choose } = setup();
  git("switch", "-q", "main");
  const added = "export function added() {\n  return 0;\n}\n";
  commit({ "src/app.ts": app.replace("export function start", `${added}export function start`) });
  git("switch", "-q", "batch");
  git("rebase", "-q", "main");
  const later = app.replace("export function start", `${added}export function start`);
  expect(await choose({ "src/app.ts": later.replace("[limit]", "[limit, 1]") })).toEqual(["list"]);
});

it("runs a spec that has no recording, or that changed after it", async () => {
  const { git, commit, choose } = setup({ record: ["session", "editor", "list", "diagram"] });
  git("switch", "-q", "main");
  commit({ "tests/fixtures/agent.ts": "export const agent = 3;\n" });
  git("switch", "-q", "batch");
  git("rebase", "-q", "main");
  expect(await choose({ "docs/a.md": "a" })).toEqual(["other", "session"]);
});

it.each<[string, Record<string, string>, string]>([
  ["src/styles.css", {}, "src/styles.css changed, and nothing records who uses it"],
  ["pnpm-lock.yaml", {}, "pnpm-lock.yaml changed"],
  ["package.json", { "package.json": '{ "dependencies": {} }' }, "package.json changed"],
  ["unknown.txt", {}, "unknown.txt changed, and nothing says who uses it"],
])("runs all of them after a change to %s", async (path, changes, because) => {
  const chosen = await setup().choose({ [path]: "changed", ...changes });
  if (path === "src/styles.css")
    expect(chosen).toEqual(["diagram", "editor", "list", "other", "session"]);
  else expect(chosen).toBe(because);
});

it("runs all of them if a spec imports something that does not exist", async () => {
  expect(await setup().choose({ "tests/fixtures/agent.ts": null })).toBe(
    "one of them imports something that does not exist",
  );
});

it("runs all of them without a recording that it can trust", async () => {
  const docs = { "docs/a.md": "a" };
  const missing = setup();
  rmSync(missing.path);
  expect(await missing.choose(docs)).toBe("there is no recording of what they use");

  const unreadable = setup();
  writeFileSync(unreadable.path, "{}");
  expect(await unreadable.choose(docs)).toBe("the recording of what they use cannot be read");

  const old = setup({ recordedAt: Date.now() - 15 * 24 * 60 * 60_000 });
  expect(await old.choose(docs)).toBe("their recording is older than 14 days");

  // A recording of a commit that main does not have, such as one of another branch.
  const other = setup();
  other.git("switch", "-q", "--orphan", "elsewhere");
  other.commit({ ...files, "another.md": "a" });
  other.git("branch", "-qf", "main");
  other.git("switch", "-qc", "work");
  expect(await other.choose(docs)).toMatch(
    /^they were recorded at \w{9}, which is not in this history$/,
  );
});

it("finds the recording from another worktree, and leaves both clean", async () => {
  const { root, git } = setup();
  const other = join(root, ".git/other");
  git("worktree", "add", "-q", other, "-b", "task");
  writeFileSync(join(other, "src/editor.ts"), files["src/editor.ts"].replace("1", "2"));
  const { chosen, because } = await chooseSpecs(changesFor(other, "main"));
  expect({ because, chosen: [...chosen.keys()] }).toEqual({ chosen: [spec("editor")] });
  expect(git("status", "--porcelain")).toBe("");
});

it("records each function at its first call, and changes no result", () => {
  const source = `export const twice = (value) => ({ value: value * 2 });
    export class Counter { count = 0; add() { this.count += 1; return this; } }
    export default function never() {}`;
  const [, code] = /^import "[^"]+";([\s\S]*)$/.exec(instrument("src/a.ts", source))!;
  const called: string[] = [];
  const run = new Function(
    "__cakeUsed",
    `${code!.replace(/export (default )?/g, "")}
    return [twice(2).value, new Counter().add().count];`.replaceAll(
      "globalThis.__cakeUsed?.",
      "__cakeUsed",
    ),
  );
  expect(run((name: string) => called.push(name))).toEqual([4, 1]);
  expect(called).toEqual(["src/a.ts#0", "src/a.ts#1"]);
});

it("reads from Playwright's report which spec files passed and what failed", () => {
  const test = (file: string, title: string, ok: boolean) => ({
    file,
    title,
    ok,
    tests: [{ results: [{ duration: 1320 }] }],
  });
  const suites = [
    { title: "a.spec.ts", specs: [test("a.spec.ts", "works", true)] },
    {
      title: "b.spec.ts",
      specs: [test("b.spec.ts", "works", true)],
      suites: [{ title: "group", specs: [test("b.spec.ts", "breaks", false)] }],
    },
  ];
  const config = { rootDir: "/repository/tests/electron" };
  expect(readReport("/repository", { config, suites, errors: [] })).toEqual({
    times: { "tests/electron/a.spec.ts": 1.3, "tests/electron/b.spec.ts": 2.6 },
    passed: ["tests/electron/a.spec.ts"],
    failed: ["tests/electron/b.spec.ts"],
    failedTests: [{ file: "tests/electron/b.spec.ts", name: "group > breaks" }],
  });
  // An error outside of any test, such as a lost worker, makes every result doubtful.
  expect(readReport("/repository", { config, suites, errors: [{}] })).toMatchObject({
    passed: [],
    failed: [],
  });
});
