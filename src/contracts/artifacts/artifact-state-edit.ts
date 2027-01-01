/* oxlint-disable anti-slop/no-runtime-typeof -- Standalone: embedded via toString, with no module dependencies. */
import type { JsonObject, JsonValue } from "../serialization/json-contract";

/* Both functions are also embedded in the isolated capture host with toString: they use nothing of
 * this module. */

export function statePointerKeys(path: string): string[] {
  if (path === "") return [];
  if (!path.startsWith("/") || /~(?![01])/u.test(path)) throw new Error("Invalid JSON pointer");
  return path
    .slice(1)
    .split("/")
    .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/**
 * Applies one edit to `root`, which it changes in place, and returns the root. `keys` are those of
 * the edit's path. An edit that does not fit throws and changes nothing.
 */
export function applyStateEdit(
  root: JsonValue,
  edit: { readonly op: "set"; path: string; value: JsonValue } | { op: "remove"; path: string },
  keys: readonly string[],
  /** `undefined` stands for a place that has no value. */
  changed?: (path: string, before: JsonValue | undefined, after: JsonValue | undefined) => void,
): JsonValue {
  // Later edits can change what this one puts in, and must not change the edit itself.
  const value: JsonValue | undefined =
    edit.op === "set" ? JSON.parse(JSON.stringify(edit.value)) : undefined;
  const isObject = (item: JsonValue): item is JsonObject =>
    item !== null && typeof item === "object" && !Array.isArray(item);
  const key = keys.at(-1);
  if (key === undefined) {
    if (value === undefined)
      throw new Error("Cannot remove the state root; replace with null instead");
    changed?.("", root, value);
    return value;
  }
  let parent = root;
  for (const step of keys.slice(0, -1)) {
    let child: JsonValue | undefined;
    if (Array.isArray(parent))
      child = Object.hasOwn(parent, step) ? parent[Number(step)] : undefined;
    else if (isObject(parent)) child = Object.hasOwn(parent, step) ? parent[step] : undefined;
    if (child === undefined) throw new Error(`Missing JSON pointer parent: ${edit.path}`);
    parent = child;
  }
  if (Array.isArray(parent)) {
    const index =
      key === "-" && value !== undefined
        ? parent.length
        : /^(0|[1-9][0-9]*)$/u.test(key)
          ? Number(key)
          : -1;
    if (index < 0 || index > parent.length || (value === undefined && index === parent.length))
      throw new Error(`Invalid array index: ${edit.path}`);
    changed?.(key === "-" ? `${edit.path.slice(0, -1)}${index}` : edit.path, parent[index], value);
    if (value === undefined) parent.splice(index, 1);
    else parent[index] = value;
    return root;
  }
  if (!isObject(parent)) throw new Error(`Non-container JSON pointer parent: ${edit.path}`);
  const known = Object.hasOwn(parent, key);
  if (value === undefined && !known) throw new Error(`Missing JSON pointer: ${edit.path}`);
  changed?.(edit.path, known ? parent[key] : undefined, value);
  if (value === undefined) Reflect.deleteProperty(parent, key);
  // A plain assignment to "__proto__" would change the prototype.
  else
    Object.defineProperty(parent, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  return root;
}
