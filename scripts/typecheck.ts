import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInherited } from "./validation-queue.mjs";

const day = 24 * 60 * 60_000;
// Beside other jobs, one checker finishes sooner than the default four, which repeat
// each other's work on shared types and take cores from running tests.
const checkArguments = ["--noEmit", "--checkers", "1"];
// A Rust port of TypeScript with the Effect checks, which @effect/tsgo includes. It finds what
// `tsc` finds for less than half the work. `--fast` would change what it finds.
export const tsrsVersion = "7.1.0";
const tsrsArguments = [`tsrs@${tsrsVersion}`, ...checkArguments];

/** Output of a Git command that ends with 1 if there is nothing to report. */
function git(checkout: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd: checkout, encoding: "utf8" });
  if (result.status !== 0 && result.status !== 1) throw new Error(result.stderr);
  return result.stdout;
}

/**
 * Names the results that a check may start from. TypeScript finds out itself which files an edit
 * affects, except for the inputs here: 7.1.2 and its port tsrs can miss errors after a change to a
 * UMD global or to a module augmentation (microsoft/TypeScript#64967, #64386), or after a package
 * resolves differently (#65954). So a change to one of them leads to a full check.
 *
 * Undefined if the installed compiler is not the one in package.json.
 */
function cacheKey(checkout: string) {
  try {
    const manifest = readFileSync(join(checkout, "package.json"), "utf8");
    const effectTsgo = realpathSync(join(checkout, "node_modules/@effect/tsgo/package.json"));
    const { version } = JSON.parse(readFileSync(effectTsgo, "utf8"));
    if (version !== JSON.parse(manifest).devDependencies["@effect/tsgo"]) return;
    const native = createRequire(effectTsgo).resolve(
      `@effect/tsgo-${process.platform}-${process.arch}/package.json`,
    );
    const hash = createHash("sha256").update(manifest);
    for (const path of [
      join(dirname(native), `artifacts/tsrs/${tsrsVersion}/tsrs`),
      join(checkout, "tsconfig.json"),
      join(checkout, "node_modules/.pnpm/lock.yaml"),
    ])
      hash.update(readFileSync(path));

    // Git on macOS does not know \s.
    const pattern =
      "^[[:space:]]*(declare[[:space:]]+(module|global)|export[[:space:]]+as[[:space:]]+namespace)";
    const list = ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.d.ts"];
    const search = ["grep", "-lzE", "--untracked", pattern, "--", "*.ts", "*.tsx", "*.mts"];
    const files = [list, search].flatMap((args) => git(checkout, ...args).split("\0"));
    for (const file of [...new Set(files)].sort())
      if (file && existsSync(join(checkout, file)))
        hash.update(`\0${file}\0`).update(readFileSync(join(checkout, file)));
    return hash.digest("hex").slice(0, 16);
  } catch {
    return;
  }
}

/** Only a session's own branch reuses results. The merge queue checks a detached commit. */
function reusesResults(checkout: string, env: NodeJS.ProcessEnv) {
  if (env.CI || env.CAKE_MERGE_CHECK) return false;
  const branch = git(checkout, "symbolic-ref", "--quiet", "--short", "HEAD").trim();
  return branch !== "" && branch !== "main";
}

/** The files of a build info whose paths are relative to `folder`, or undefined if it is damaged. */
function checkedFiles(path: string, folder: string) {
  try {
    const { fileNames, fileInfos, options } = JSON.parse(readFileSync(path, "utf8"));
    if (!fileNames.length || !fileInfos.length || typeof options !== "object") return;
    return (fileNames as string[])
      .filter((name) => name.startsWith("."))
      .map((name) => resolve(folder, name));
  } catch {
    return;
  }
}

function removeOld(folder: string, keep: string, maxAgeMs: number) {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (path !== keep && stat && Date.now() - stat.mtimeMs > maxAgeMs)
      rmSync(path, { force: true });
  }
}

/** Checks the whole project. On a session's branch it reuses the results of earlier checks. */
async function typecheck(checkout: string, full: boolean, env = process.env) {
  const effectTsgo = join(checkout, "node_modules/.bin/effect-tsgo");
  const key = cacheKey(checkout);
  if (!key) {
    console.error(
      "[cake:typecheck] full check: node_modules is not what package.json asks for; `pnpm install` updates it",
    );
    return await runInherited(effectTsgo, tsrsArguments, { cwd: checkout });
  }
  // Cake removes a worktree only if it knows every ignored folder in it, and it knows this one.
  const own = join(checkout, ".vitest-cache/typecheck");
  // Worktrees link to the main checkout's node_modules, so they share this folder.
  const shared = join(checkout, "node_modules/.cache/typecheck");
  mkdirSync(own, { recursive: true });
  mkdirSync(shared, { recursive: true });
  const last = join(own, `${key}.tsbuildinfo`);
  const start = join(shared, `${key}.tsbuildinfo`);
  removeOld(own, last, day);

  const from =
    full || !reusesResults(checkout, env)
      ? undefined
      : // Removing a file can make an import find another one, which TypeScript can miss (#65954).
        [last, start].find((path) => checkedFiles(path, own)?.every((file) => existsSync(file)));
  // The compiler updates a private copy, so a stopped run or a second one cannot damage the results.
  const working = join(own, `${key}.${process.pid}.tsbuildinfo`);
  rmSync(working, { force: true });
  if (from) copyFileSync(from, working);
  console.error(
    `[cake:typecheck] ${!from ? "full check" : `incremental check from ${from === last ? "the last results here" : "the shared results"}`}`,
  );
  try {
    const code = await runInherited(
      effectTsgo,
      [...tsrsArguments, "--incremental", "--tsBuildInfoFile", working],
      { cwd: checkout },
    );
    if (code <= 2 && checkedFiles(working, own)) {
      if (!from && code === 0 && lstatSync(join(checkout, "node_modules")).isSymbolicLink()) {
        const copy = join(shared, `${key}.${process.pid}.tsbuildinfo`);
        copyFileSync(working, copy);
        renameSync(copy, start);
        removeOld(shared, start, 30 * day);
      }
      renameSync(working, last);
    }
    if (from && code !== 0)
      console.error(
        "[cake:typecheck] If an error looks outdated, `pnpm typecheck --full` checks without earlier results.",
      );
    return code;
  } finally {
    rmSync(working, { force: true });
  }
}

/**
 * Whether tsrs reports exactly what `tsc` reports on Cake. The code has no errors, so the
 * comparison turns on stricter settings and every Effect rule, which gives thousands to compare.
 */
function compare(checkout: string) {
  const bin = join(checkout, "node_modules/.bin");
  const folder = join(checkout, ".vitest-cache/typecheck");
  const project = join(folder, `compare.${process.pid}.json`);
  const json = (path: string) => JSON.parse(readFileSync(join(checkout, path), "utf8"));
  const { properties: rules } = json("node_modules/@effect/tsgo/schema.json").definitions
    .effectLanguageServicePluginDiagnosticSeverityDefinition;
  const [effectPlugin] = json("tsconfig.json").compilerOptions.plugins;
  const diagnosticSeverity = Object.fromEntries(Object.keys(rules).map((rule) => [rule, "error"]));
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    project,
    JSON.stringify({
      extends: "../../tsconfig.json",
      compilerOptions: {
        exactOptionalPropertyTypes: true,
        noImplicitOverride: true,
        noPropertyAccessFromIndexSignature: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        plugins: [{ ...effectPlugin, diagnosticSeverity }],
      },
    }),
  );
  const run = (command: string, args: string[]) => {
    const options = { cwd: checkout, encoding: "utf8", maxBuffer: 2 ** 30 } as const;
    console.log(spawnSync(join(bin, command), [...args, "--version"], options).stdout.trim());
    const result = spawnSync(
      join(bin, command),
      [...args, ...checkArguments, "--pretty", "false", "-p", project],
      options,
    );
    const errors = new Set(result.stdout.split("\n").filter((line) => / TS\d+: /.test(line)));
    // With these settings there are always errors, so none means that the compiler did not run.
    if (!errors.size) throw new Error(`${command} found nothing:\n${result.stderr}`);
    return errors;
  };
  try {
    const expected = run("tsc", []);
    const actual = run("effect-tsgo", [`tsrs@${tsrsVersion}`]);
    const different = [
      ...[...expected].filter((error) => !actual.has(error)).map((error) => `only tsc:  ${error}`),
      ...[...actual].filter((error) => !expected.has(error)).map((error) => `only tsrs: ${error}`),
    ];
    const effect = [...expected].filter((error) => error.includes(" effect(")).length;
    console.log(different.slice(0, 50).join("\n"));
    console.log(
      `${different.length} different; tsc found ${expected.size}, ${effect} of them from Effect rules`,
    );
    return different.length ? 1 : 0;
  } finally {
    rmSync(project, { force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const options = args.filter((arg) => arg !== "--full");
  if (args.includes("--compare")) process.exitCode = compare(resolve("."));
  else if (options.length)
    process.exitCode = await runInherited("effect-tsgo", [...tsrsArguments, ...options]);
  else process.exitCode = await typecheck(resolve("."), args.includes("--full"));
}
