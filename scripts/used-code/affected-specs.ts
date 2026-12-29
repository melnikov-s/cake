import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  changedCode,
  hunksOf,
  lineAfter,
  SourceCode,
  type Hunk,
  type Import,
} from "./changed-code.ts";
import type { Recording } from "./recording.ts";

const git = (root: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1024 ** 3,
    stdio: ["ignore", "pipe", "ignore"],
  });
interface Reason {
  /** The part of all specs that call the same function. Everything at the start of Cake is near 1. */
  readonly share: number;
  readonly text: string;
}
const isCode = (path: string) => /\.tsx?$/.test(path) && !path.endsWith(".d.ts");

/** `git diff -U0` between two versions of `src`, by file. */
function hunksByFile(root: string, ...versions: string[]) {
  const hunks = new Map<string, Hunk[]>();
  const diff = git(
    root,
    "diff",
    "-U0",
    "--no-renames",
    "--no-ext-diff",
    "--no-color",
    ...versions,
    "--",
    "src",
  );
  for (const part of diff.split(/^diff --git /m).slice(1)) {
    const path = /^(?:---|\+\+\+) [ab]\/(.+?)\t?$/m.exec(part)?.[1];
    if (path) hunks.set(path, hunksOf(part));
  }
  return hunks;
}

/**
 * The specs that the changes since `base` can break, each with the reason. A spec is affected if it
 * called a function that changed, or one that mentions a changed constant, schema or import.
 *
 * The recording is of an older commit than `base`. A function is found again by its first line. If
 * that line is new since then, everything that mentions the function's name counts instead.
 */
export function affectedSpecs(root: string, base: string, files: string[], recording: Recording) {
  const reasons = new Map<string, Reason>();
  const everySpec = (text: string) => {
    for (const spec of recording.specs) reasons.set(spec, { share: 0, text });
  };
  const changed = new Set(files);

  const show = (commit: string, path: string) => {
    try {
      return git(root, "show", `${commit}:${path}`);
    } catch {
      return undefined;
    }
  };
  /** The code before the changes. */
  const codes = new Map<string, SourceCode | undefined>();
  const codeOf = (path: string) => {
    if (!isCode(path)) return undefined;
    if (!codes.has(path)) {
      const source = changed.has(path)
        ? show(base, path)
        : existsSync(join(root, path))
          ? readFileSync(join(root, path), "utf8")
          : undefined;
      codes.set(path, source === undefined ? undefined : new SourceCode(path, source));
    }
    return codes.get(path);
  };
  const all = new Set([
    ...globSync("src/**/*.{ts,tsx}", { cwd: root }),
    ...[...changed].filter((path) => show(base, path) !== undefined),
  ]);
  for (const path of all) if (!codeOf(path)) all.delete(path);

  const resolveModule = (from: string, module: string) => {
    const name = module.replace(/\?.*$/, "");
    const target = name.startsWith("@/")
      ? join("src/renderer", name.slice(2))
      : name.startsWith(".")
        ? relative(root, resolve(root, dirname(from), name))
        : undefined;
    if (!target) return undefined;
    return (
      [
        target,
        `${target}.ts`,
        `${target}.tsx`,
        `${target}/index.ts`,
        target.replace(/\.js$/, ".ts"),
      ].find(
        (path) =>
          all.has(path) ||
          changed.has(path) ||
          (/\.\w+$/.test(path) && existsSync(join(root, path))),
      ) ?? target
    );
  };
  const importers = new Map<string, { by: string; item: Import }[]>();
  const loaders = new Map<string, { by: string; at: number; url: boolean }[]>();
  const add = <T>(map: Map<string, T[]>, key: string | undefined, value: T) => {
    if (!key) return;
    const values = map.get(key);
    if (values) values.push(value);
    else map.set(key, [value]);
  };
  for (const by of all) {
    const code = codeOf(by)!;
    for (const item of code.imports) add(importers, resolveModule(by, item.module), { by, item });
    for (const { module, at, url } of code.loads)
      add(loaders, resolveModule(by, module), { by, at, url });
  }

  const sinceRecording = hunksByFile(root, recording.commit, base);
  const recorded = new Map<string, SourceCode | undefined>();
  /** The index of a function in the recording. */
  const recordedIndex = (path: string, index: number) => {
    const hunks = sinceRecording.get(path);
    if (!hunks) return index;
    if (!recorded.has(path)) {
      const source = show(recording.commit, path);
      recorded.set(path, source === undefined ? undefined : new SourceCode(path, source));
    }
    const old = recorded.get(path);
    const code = codeOf(path)!;
    if (!old) return undefined;
    const lineOf = (code: SourceCode, item: { start: number }) => code.lineOf(item.start);
    const line = lineOf(code, code.functions[index]!);
    const oldLine = lineAfter(
      line,
      hunks.map(({ from, to }) => ({ from: to, to: from })),
    );
    if (oldLine === undefined) return undefined;
    const first = code.functions.findIndex((item) => lineOf(code, item) === line);
    const oldFirst = old.functions.findIndex((item) => lineOf(old, item) === oldLine);
    return oldFirst < 0 ? undefined : oldFirst + index - first;
  };

  const seen = new Set<string>();
  const pending: { path: string; name: string; reason: string }[] = [];
  const nameChanged = (path: string, name: string, reason: string) => {
    const key = `${path}\0${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    pending.push({ path, name, reason });
  };
  const masks = (path: string, mask: string | undefined, reason: string) => {
    if (!mask) return;
    const bits = BigInt(`0x${mask}`);
    const callers = recording.specs.filter((_, index) => (bits >> BigInt(index)) & 1n);
    const share = callers.length / recording.specs.length;
    for (const spec of callers)
      if (share < (reasons.get(spec)?.share ?? Infinity))
        reasons.set(spec, { share, text: `calls ${path}, ${reason}` });
  };
  const functionChanged = (path: string, index: number, reason: string) => {
    const old = recordedIndex(path, index);
    if (old !== undefined) return masks(path, recording.functions[path]?.[old], reason);
    const names = codeOf(path)!.statementAt(codeOf(path)!.functions[index]!.start)?.names ?? [];
    if (names.length === 0) return fileChanged(path, reason);
    for (const name of names) nameChanged(path, name, reason);
  };
  const fileChanged = (path: string, reason: string) => {
    for (const mask of Object.values(recording.functions[path] ?? {})) masks(path, mask, reason);
  };
  const exportChanged = (path: string, name: string, reason: string) => {
    for (const { by, item } of importers.get(path) ?? []) {
      if (item.imported !== name && item.imported !== "*") continue;
      if (item.local === undefined) {
        const exported = item.exported === "*" ? name : item.exported;
        if (exported) nameChanged(by, exported, reason);
      } else nameChanged(by, item.imported === "*" ? `${item.local}.${name}` : item.local, reason);
    }
    for (const { by, at } of loaders.get(path) ?? []) {
      const inside = codeOf(by)!.functionAt(at);
      if (inside >= 0) functionChanged(by, inside, reason);
      else
        for (const name of codeOf(by)!.statementAt(at)?.names ?? []) nameChanged(by, name, reason);
    }
  };

  /** What a web worker calls may not reach the recording, so whoever starts it stands for it. */
  const startedBy = new Map<string, { by: string; at: number }[]>();
  for (const [worker, starts] of loaders)
    for (const { by, at, url } of starts)
      if (url) {
        const inside = new Set([worker]);
        for (const path of inside) {
          add(startedBy, path, { by, at });
          for (const { module } of codeOf(path)?.imports ?? []) {
            const next = resolveModule(path, module);
            if (next && all.has(next)) inside.add(next);
          }
        }
      }

  const hunks = hunksByFile(root, base);
  for (const path of changed) {
    const uses = [...(importers.get(path) ?? []), ...(loaders.get(path) ?? [])];
    // Outside of `src`, only what the app imports, such as its guides for agents.
    if (!path.startsWith("src/") && uses.length === 0) continue;
    const reason = `which uses ${path}`;
    for (const { by, at } of startedBy.get(path) ?? []) {
      const inside = codeOf(by)!.functionAt(at);
      if (inside >= 0) functionChanged(by, inside, reason);
    }
    if (!isCode(path)) {
      // A stylesheet or a page affects everything on it, and other files are not tracked.
      if (uses.length === 0 || uses.some((use) => "item" in use && use.item.imported === ""))
        everySpec(`${path} changed, and nothing records who uses it`);
      else exportChanged(path, "default", reason);
      continue;
    }
    const before = codeOf(path);
    // Whoever uses a new file has changed too.
    if (!before) continue;
    const source = existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : "";
    const difference = changedCode(before, new SourceCode(path, source), hunks.get(path) ?? []);
    for (const index of difference.functions) functionChanged(path, index, "which changed");
    for (const name of difference.names)
      nameChanged(path, name, `which uses \`${name}\` of ${path}`);
    if (difference.effects) fileChanged(path, "which changed");
  }
  for (const { path, name, reason } of pending) {
    const code = codeOf(path);
    if (!code) continue;
    const { functions, statements } = code.mentions(name);
    for (const index of functions) functionChanged(path, index, reason);
    for (const { names } of statements) {
      if (names.length === 0) fileChanged(path, reason);
      for (const next of names) nameChanged(path, next, reason);
    }
    // A member of a namespace has already been followed from the module that exports it.
    if (name.includes(".")) continue;
    for (const exported of code.renamed.get(name) ?? [name]) exportChanged(path, exported, reason);
  }
  return { reasons, importedFiles: importers.keys() };
}
