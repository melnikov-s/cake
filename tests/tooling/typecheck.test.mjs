import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

const script = resolve("scripts/typecheck.ts");
const { CI: _ci, CAKE_MERGE_CHECK: _mergeCheck, ...env } = process.env;

/** `value` reaches `user.ts` through an inferred type and a re-export, neither of which changes. */
const sources = {
  "src/value.ts": "export const value = () => 1;\n",
  "src/inferred.ts":
    'import { value } from "./value";\nexport const inferred = () => ({ nested: value() });\n',
  "src/barrel.ts": 'export * from "./inferred";\n',
  "src/user.ts":
    'import { inferred } from "./barrel";\nexport const n: number = inferred().nested;\n',
  "src/action.ts": "export const act = (): void => {};\n",
  "src/caller.ts": 'import { act } from "./action";\nact();\n',
  "src/unrelated.ts": "export const unrelated = 1;\n",
};
const floatingEffect =
  'import { Effect } from "effect";\nexport const act = () => Effect.log("never executed");\n';

function fixture(t) {
  const root = mkdtempSync(resolve(".workflow-node-test-typecheck-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // A folder of its own, so that the test cannot touch the real shared cache.
  const modules = join(root, "node_modules");
  mkdirSync(join(modules, ".pnpm"), { recursive: true });
  writeFileSync(join(modules, ".pnpm/lock.yaml"), "first install");
  for (const name of [".bin", "typescript", "effect", "@effect", "@types"])
    symlinkSync(resolve("node_modules", name), join(modules, name));

  const checkout = (name, branch = name) => {
    const path = join(root, name);
    const write = (file, text) => {
      mkdirSync(dirname(join(path, file)), { recursive: true });
      writeFileSync(join(path, file), text);
    };
    const git = (...args) => {
      const result = spawnSync("git", args, { cwd: path, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
    };
    const { paths: _paths, ...compilerOptions } = JSON.parse(
      readFileSync("tsconfig.json", "utf8"),
    ).compilerOptions;
    write("package.json", readFileSync("package.json", "utf8"));
    write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: { ...compilerOptions, types: ["node"] },
        include: ["src"],
      }),
    );
    for (const [file, text] of Object.entries(sources)) write(file, text);
    symlinkSync(modules, join(path, "node_modules"));
    git("init", "--quiet", "--initial-branch", branch);
    const start = (options = {}) => {
      const child = spawn(process.execPath, [script, ...(options.args ?? [])], {
        cwd: path,
        env: { ...env, ...options.env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (data) => (output += data));
      child.stderr.on("data", (data) => (output += data));
      const done = new Promise((resolve) =>
        child.once("close", (code) =>
          resolve({ code, output, full: output.includes("full check") }),
        ),
      );
      return { child, done };
    };
    const caches = () => readdirSync(join(path, ".vitest-cache/typecheck"));
    return { path, write, git, start, check: (options) => start(options).done, caches };
  };
  return { checkout, modules, shared: join(modules, ".cache/typecheck") };
}

async function passes(run, full) {
  const result = await run;
  assert.equal(result.code, 0, result.output);
  assert.equal(result.full, full, result.output);
}
async function fails(run, full, ...patterns) {
  const result = await run;
  assert.notEqual(result.code, 0, result.output);
  assert.equal(result.full, full, result.output);
  for (const pattern of patterns) assert.match(result.output, pattern);
}

test("a repeated check finds errors in files that depend on the changed one, until they are fixed", async (t) => {
  const work = fixture(t).checkout("work");
  await passes(work.check(), true);
  await passes(work.check(), false);

  work.write("src/value.ts", 'export const value = () => "text";\n');
  work.write("src/action.ts", floatingEffect);
  const errors = [
    /src\/user\.ts\(2,14\): error TS2322/,
    /src\/caller\.ts\(2,1\): error.*floatingEffect/,
  ];
  await fails(work.check(), false, ...errors);
  // Nothing changed, so these come from the cache.
  await fails(work.check(), false, ...errors);
  // An edit elsewhere does not hide them.
  work.write("src/unrelated.ts", "export const unrelated = 2;\n");
  await fails(work.check(), false, ...errors);

  work.write("src/value.ts", sources["src/value.ts"]);
  work.write("src/action.ts", sources["src/action.ts"]);
  await passes(work.check(), false);

  rmSync(join(work.path, "src/value.ts"));
  await fails(work.check(), true, /src\/inferred\.ts.*TS2307/);
});

test("a new checkout starts from the shared cache and still finds what is different in it", async (t) => {
  const { checkout, shared } = fixture(t);
  await passes(checkout("first").check(), true);
  assert.equal(readdirSync(shared).length, 1);

  const second = checkout("second");
  second.write("src/value.ts", 'export const value = () => "text";\n');
  second.write("src/action.ts", floatingEffect);
  await fails(second.check(), false, /src\/user\.ts.*TS2322/, /src\/caller\.ts\(2,1\): error/);
  // Its errors stay in its own cache.
  await passes(checkout("third").check(), false);
});

test("the merge check, CI and main never reuse results", async (t) => {
  const { checkout } = fixture(t);
  await passes(checkout("main").check(), true);
  await passes(checkout("again", "main").check(), true);

  const work = checkout("work");
  await passes(work.check(), false);
  await passes(work.check({ env: { CI: "true" } }), true);
  await passes(work.check({ env: { CAKE_MERGE_CHECK: "1" } }), true);
  await passes(work.check({ args: ["--full"] }), true);
  work.git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "x",
  );
  work.git("checkout", "--quiet", "--detach");
  await passes(work.check(), true);
});

test("a damaged cache, a stopped run and another configuration lead to a full check", async (t) => {
  const { checkout, shared } = fixture(t);
  const work = checkout("work");
  await passes(work.check(), true);
  const [cache] = work.caches();
  const path = join(work.path, ".vitest-cache/typecheck", cache);
  const good = readFileSync(path, "utf8");

  const stopped = work.start();
  stopped.child.stderr.once("data", () => stopped.child.kill("SIGTERM"));
  await stopped.done;
  assert.equal(readFileSync(path, "utf8"), good);

  rmSync(shared, { recursive: true });
  truncateSync(path, 100);
  await passes(work.check(), true);

  const config = JSON.parse(readFileSync(join(work.path, "tsconfig.json"), "utf8"));
  config.compilerOptions.plugins[0].diagnosticSeverity.floatingEffect = "off";
  work.write("tsconfig.json", JSON.stringify(config));
  await passes(work.check(), true);
});

test("checks at the same time in one checkout both find the error and leave a usable cache", async (t) => {
  const work = fixture(t).checkout("work");
  await passes(work.check(), true);
  work.write("src/value.ts", 'export const value = () => "text";\n');
  await Promise.all([1, 2].map(() => fails(work.check(), false, /src\/user\.ts.*TS2322/)));
  assert.equal(work.caches().length, 1);
  await fails(work.check(), false, /src\/user\.ts.*TS2322/);
});

test("changes that TypeScript can miss lead to a full check", async (t) => {
  const { checkout, modules } = fixture(t);
  const work = checkout("work");
  // microsoft/TypeScript#65954: `./shape` falls back to the folder, and no importer changed.
  work.write("src/shape/index.ts", 'export const shape = "text";\n');
  work.write("src/shape.ts", "export const shape = 1;\n");
  work.write("src/middle.ts", 'export { shape } from "./shape";\n');
  work.write(
    "src/area.ts",
    'import { shape } from "./middle";\nexport const area: number = shape;\n',
  );
  // microsoft/TypeScript#64967 and #64386
  const umd = (type) => `export as namespace Umd;\nexport interface Item { value: ${type} }\n`;
  const augmentation = (type) =>
    `import "./entry";\ndeclare module "./entry" { interface Registry { value: ${type} } }\n`;
  work.write("src/umd.d.ts", umd("number"));
  work.write("src/client.ts", "export const read = (item: Umd.Item): number => item.value;\n");
  work.write("src/registry.ts", "export interface Registry {}\n");
  work.write("src/entry.ts", 'export type { Registry } from "./registry";\n');
  work.write("src/augment.ts", augmentation("number"));
  work.write(
    "src/consumer.ts",
    'import type { Registry } from "./registry";\nexport const v: Registry["value"] = 1;\n',
  );
  await passes(work.check(), true);
  await passes(work.check(), false);

  rmSync(join(work.path, "src/shape.ts"));
  await fails(work.check(), true, /src\/area\.ts.*TS2322/);
  work.write("src/shape.ts", "export const shape = 1;\n");
  await passes(work.check(), false);

  work.write("src/umd.d.ts", umd("string"));
  await fails(work.check(), true, /src\/client\.ts.*TS2322/);
  work.write("src/umd.d.ts", umd("number"));
  work.write("src/augment.ts", augmentation("string"));
  await fails(work.check(), true, /src\/consumer\.ts.*TS2322/);
  work.write("src/augment.ts", augmentation("number"));

  writeFileSync(join(modules, ".pnpm/lock.yaml"), "second install");
  await passes(work.check(), true);
  await passes(work.check(), false);

  const manifest = JSON.parse(readFileSync(join(work.path, "package.json"), "utf8"));
  manifest.devDependencies["@effect/tsgo"] = "0.67.1";
  work.write("package.json", JSON.stringify(manifest));
  await passes(work.check(), true);
  await passes(work.check(), true);
});
