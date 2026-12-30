import { isBuiltin } from "node:module";

/**
 * The only text of a stack that Cake keeps: places in its own files, its packages and Node. A
 * place is rebuilt from checked parts, never copied from the line, and anything unexpected drops
 * the whole frame.
 *
 * The thread that watches for freezes runs this file from its source text, in front of its own,
 * so it can import nothing but Node's modules. The types are in `own-code.d.ts`.
 */
const MAX_PLACES = 6;

/** @type {(source: string, roots: readonly string[]) => string | undefined} */
function placeOf(source, roots) {
  const withoutQuery = (/** @type {string} */ address) => address.split(/[?#]/)[0] ?? "";
  if (source.startsWith("node:")) {
    const name = withoutQuery(source);
    return isBuiltin(name) || /^node:(?:internal|electron)\/[\w/]{1,60}$/.test(name)
      ? name
      : undefined;
  }
  const root = roots.find((candidate) => source.startsWith(candidate));
  if (!root) return undefined;
  const path = withoutQuery(source.slice(root.length)).replace(
    /^node_modules\/\.pnpm\/.*?\/node_modules\//,
    "node_modules/",
  );
  // How Effect runs an operation is in every stack and explains none.
  if (path.startsWith("node_modules/effect/") || path.split("/").includes("..")) return undefined;
  return /^(?:out|src|node_modules)\/[\w@./+-]{1,200}$/.test(path) ? path : undefined;
}

/** @type {(stack: string, roots: readonly string[]) => string[]} */
export function ownCode(stack, roots) {
  const places = [];
  let onlyNode = true;
  for (const line of stack.split("\n")) {
    const [, text, row, column, bracket] =
      /^\s*at (?:async )?(.+):(\d{1,7}):(\d{1,7})(\)?)$/.exec(line) ?? [];
    if (!text) continue;
    const open = bracket ? text.indexOf(" (") : -1;
    const place = placeOf(open < 0 ? text : text.slice(open + 2), roots);
    if (!place) continue;
    const name = text
      .slice(0, Math.max(0, open))
      .replace(/^new /, "")
      .replace(/ \[as .*$/, "");
    const inNode = place.startsWith("node:");
    // Whether Cake waits is told by its own place, however many Node functions are above it.
    if (places.length === MAX_PLACES) {
      if (inNode) continue;
      places.pop();
    }
    onlyNode &&= inNode;
    places.push(`${/^[\w$.<>#]{1,80}$/.test(name) ? `${name} ` : ""}${place}:${row}:${column}`);
    if (places.length === MAX_PLACES && !onlyNode) break;
  }
  return places;
}
