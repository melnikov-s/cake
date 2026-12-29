import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { build } from "esbuild";

/** Tests often write their own copies of these in a temporary directory. */
const commonNames = new Set(["package.json", "README.md", "AGENTS.md", "DESIGN.md"]);
const importSpecifier =
  /\bfrom\s+"[^"]+"|\bimport\s+"[^"]+"|\bimport\(\s*"[^"]+"|\bvi\.\w+(<[^(]*>)?\(\s*"[^"]+"/g;

/** Repository files and directories that a source file names in a string, other than its imports. */
export function namedPaths(root: string, file: string, source: string) {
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

/** What a test runs when it names a built program or one that it bundles itself. */
const programsIn: [RegExp, (name: string) => string[]][] = [
  // The server also serves the browser client.
  [/\bout\/server\b/g, () => ["src/server/main.ts", ...browserClient]],
  [/\bout\/browser\b/g, () => browserClient],
  [/\bbackendBundle\(\s*"([\w-]+)"/g, (name) => [`tests/integration/fixtures/${name}.ts`]],
  // A program in a template string, as a child process gets it.
  [/\b((?:tests|scripts|src)\/[\w./-]+\.(?:ts|tsx|mjs))\b/g, (name) => [name]],
];
const browserClient = ["src/renderer/browser/index.html", "src/renderer/browser-main.ts"];
const code = /\.(ts|tsx|mjs|js)$/;
const testFile = /\.(test|spec)\.tsx?$/;

/** Every repository file behind each file that a bundler reaches from `entries`. */
async function bundlerImports(root: string, entries: string[]) {
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: entries,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    packages: "external",
    outdir: "out/unused",
    write: false,
    metafile: true,
    logLevel: "silent",
    loader: { ".png": "empty", ".svg": "empty", ".woff2": "empty", ".html": "empty" },
    plugins: [
      {
        name: "imports-only",
        setup(builder) {
          builder.onResolve({ filter: /^virtual:|^electron$/ }, ({ path }) => ({
            path,
            external: true,
          }));
          // `?raw`, `?inline` and `?worker` read the same file.
          builder.onResolve({ filter: /^\..*\?\w+$/ }, ({ path, resolveDir }) => ({
            path: resolve(resolveDir, path.replace(/\?\w+$/, "")),
            namespace: "asset",
          }));
          builder.onLoad({ filter: /.*/, namespace: "asset" }, () => ({
            contents: "",
            loader: "text",
          }));
        },
      },
    ],
  });
  return new Map(
    Object.entries(metafile.inputs).map(([path, { imports }]) => [
      path.replace(/^asset:/, "").replace(`${root}/`, ""),
      imports
        .filter(({ external }) => !external)
        .map((item) => item.path.replace(/^asset:/, "").replace(`${root}/`, "")),
    ]),
  );
}

/**
 * The files that each of these tests uses in any way: imported, named in a string, or part of a
 * program that it runs. The value of each file is the file through which the test got there.
 * `pages` are the ones in a page of its own that the test bundles and shows.
 * Without `builds`, the parts of the built app do not count. Undefined if one of them imports
 * something that does not exist, so that nobody can tell.
 */
export async function filesUsedBy(root: string, tests: string[], { builds = true } = {}) {
  const edges = new Map<string, { imported: string[]; named: Set<string> }>();
  let pending = tests;
  while (pending.length) {
    const imports = await bundlerImports(root, pending).catch(() => undefined);
    if (!imports) return undefined;
    const next = new Set<string>();
    for (const [file, imported] of imports) {
      if (edges.has(file)) continue;
      const source = existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : "";
      const named = new Set<string>();
      if (file.startsWith("tests/")) {
        for (const path of namedPaths(root, file, source))
          if (!testFile.test(path)) named.add(path);
        for (const [pattern, programs] of builds ? programsIn : programsIn.slice(-1))
          for (const [, name = ""] of source.matchAll(pattern))
            for (const program of programs(name))
              // A test that names another one only refers to it.
              if (!testFile.test(program) && existsSync(join(root, program))) named.add(program);
      }
      for (const [, url] of source.matchAll(/new URL\(\s*"(\.[^"]+)",\s*import\.meta\.url/g)) {
        const path = relative(root, resolve(root, dirname(file), url!));
        if (existsSync(join(root, path))) named.add(path);
      }
      edges.set(file, { imported, named });
      for (const path of named) if (code.test(path)) next.add(path);
    }
    pending = [...next].filter((file) => !edges.has(file));
  }
  return new Map(
    tests.map((test) => {
      const files = new Map<string, string>([[test, test]]);
      const pages = new Set<string>();
      const follow = (file: string, used: Iterable<string>) => {
        for (const path of used) if (!files.has(path)) files.set(path, file);
      };
      for (const file of files.keys()) {
        const { imported = [], named = [] } = edges.get(file) ?? {};
        follow(file, imported);
        follow(file, named);
        for (const path of named) if (path.endsWith(".tsx")) pages.add(path);
      }
      for (const file of pages) {
        const { imported = [], named = [] } = edges.get(file) ?? {};
        for (const path of [...imported, ...named]) pages.add(path);
      }
      return [test, { files, pages }];
    }),
  );
}

/** Why all of a suite runs without the result of `filesUsedBy`. */
export const brokenImports = "one of them imports something that does not exist";

/** The changed file that a test uses, with the way to it. A named directory stands for its files. */
export function wayToChange(root: string, used: Map<string, string>, changed: string[]) {
  for (const file of changed) {
    let end: string | undefined = file;
    while (end !== "." && !used.has(end)) end = dirname(end);
    if (end === "." || (end !== file && !isDirectory(join(root, end)))) continue;
    const way = [file];
    for (let at = end; used.get(at) !== at; at = used.get(at)!) if (at !== file) way.unshift(at);
    return way;
  }
  return undefined;
}
const isDirectory = (path: string) => existsSync(path) && statSync(path).isDirectory();
