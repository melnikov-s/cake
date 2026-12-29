import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import type { Plugin as EsbuildPlugin } from "esbuild";
import type { Plugin } from "vite";
import { functionsIn, parseSource } from "./functions.ts";

// Every build runs in the repository root. electron-vite bundles this file into its config, so
// `import.meta.dirname` would be another directory.
const root = process.cwd();
const runtime = resolve(root, "scripts/used-code/runtime.js");

/** Makes every function of a source file report its first call. */
export function instrument(path: string, source: string) {
  const edits: { at: number; text: string }[] = [];
  for (const [index, item] of functionsIn(parseSource(path, source)).entries()) {
    // `globalThis`, because some functions are sent to other pages as text.
    const call = `globalThis.__cakeUsed?.(${JSON.stringify(`${path}#${index}`)})`;
    if (item.expression)
      edits.push({ at: item.bodyStart, text: `(${call},(` }, { at: item.bodyEnd, text: "))" });
    else edits.push({ at: item.bodyStart, text: `;${call};` });
  }
  // At the same offset an inner function starts after its outer one, and ends before it.
  const ordered = edits
    .map((edit, order) => ({ ...edit, order }))
    .sort((a, b) => a.at - b.at || a.order - b.order);
  let result = `import ${JSON.stringify(runtime)};`;
  let from = 0;
  for (const { at, text } of ordered) {
    result += source.slice(from, at) + text;
    from = at;
  }
  return result + source.slice(from);
}

const sourceFile = (id: string) => {
  const path = relative(root, id);
  return /^src\/.*\.tsx?$/.test(path) && !path.endsWith(".d.ts") ? path : undefined;
};

/** For the builds that `CAKE_RECORD_USED_CODE=1` asks for. Before any plugin that changes sources. */
export const recordUsedCode = (): Plugin[] =>
  process.env.CAKE_RECORD_USED_CODE === "1"
    ? [
        {
          name: "cake-record-used-code",
          enforce: "pre",
          transform(source, id) {
            const path = sourceFile(id);
            return path ? { code: instrument(path, source), map: null } : undefined;
          },
        },
      ]
    : [];

export const recordUsedCodeInServer = (): EsbuildPlugin[] =>
  process.env.CAKE_RECORD_USED_CODE === "1"
    ? [
        {
          name: "cake-record-used-code",
          setup(builder) {
            builder.onLoad({ filter: /\/src\/.*\.tsx?$/, namespace: "file" }, async (args) => {
              const path = sourceFile(args.path);
              if (!path) return undefined;
              return {
                contents: instrument(path, await readFile(args.path, "utf8")),
                loader: path.endsWith("x") ? ("tsx" as const) : ("ts" as const),
              };
            });
          },
        },
      ]
    : [];
