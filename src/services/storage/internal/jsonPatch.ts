import { Schema } from "effect";
import type { JsonObject, JsonValue } from "../../../contracts/serialization/json-contract";

/**
 * The difference between two JSON values, small enough to append instead of rewriting the document.
 *
 * - `{ v }` replaces the value.
 * - `{ o, d }` changes or adds the members in `o` and removes those named in `d`.
 * - `{ a }` builds the new array in order: `[from, count]` keeps old elements, `{ v }` adds one and
 *   `{ i, p }` changes old element `i`.
 *
 * Any correct pairing of old and new elements gives a correct patch. The rules for finding one below
 * only decide how small it is.
 */
export type Patch =
  | { readonly v: JsonValue }
  | { readonly o: Readonly<Record<string, Patch>>; readonly d?: readonly string[] }
  | { readonly a: readonly ArrayStep[] };
type ArrayStep =
  | readonly [from: number, count: number]
  | { readonly v: JsonValue }
  | { readonly i: number; readonly p: Patch };

type Json = JsonValue | undefined;

const isArray = (value: Json): value is readonly JsonValue[] => Array.isArray(value);
export const isObject = (value: Json): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = Schema.is(Schema.String);

/** A member that is `undefined` is not written to JSON, so it counts as absent. */
const definedEntries = (value: JsonObject) =>
  Object.entries(value).filter(([, member]) => member !== undefined);

/** Whether both are the same JSON. The order of object members does not matter. */
export function sameJson(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (isArray(a))
    return (
      isArray(b) && a.length === b.length && a.every((item, index) => sameJson(item, b[index]))
    );
  if (!isObject(a) || !isObject(b)) return false;
  const members = definedEntries(a);
  return (
    members.length === definedEntries(b).length &&
    members.every(([key, member]) => Object.hasOwn(b, key) && sameJson(member, b[key]))
  );
}

/** Names a record across versions. The most specific key comes first: a session has many turns. */
const identityKeys = ["id", "turnId", "requestId", "sessionId", "familyId", "path"];
function identityOf(value: JsonValue) {
  if (!isObject(value)) return undefined;
  const key = identityKeys.find((name) => isString(value[name]));
  return key && `${key}:${String(value[key])}`;
}

function diffArrays(
  before: readonly JsonValue[],
  after: readonly JsonValue[],
): readonly ArrayStep[] | undefined {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && sameJson(before[start], after[start])) start++;
  if (start === before.length && start === after.length) return undefined;
  let end = 0;
  while (
    end < shortest - start &&
    sameJson(before[before.length - 1 - end], after[after.length - 1 - end])
  )
    end++;

  const steps: ArrayStep[] = [];
  const keep = (from: number, count: number) => {
    if (!count) return;
    const last = steps.at(-1);
    if (last && "length" in last && last[0] + last[1] === from)
      steps[steps.length - 1] = [last[0], last[1] + count];
    else steps.push([from, count]);
  };
  keep(0, start);

  const unused = new Set<number>();
  for (let index = start; index < before.length - end; index++) unused.add(index);
  const added = after.slice(start, after.length - end);
  const sources = new Map<number, number>();
  const pair = (position: number, index: number | undefined) => {
    if (index === undefined || !unused.delete(index)) return;
    sources.set(position, index);
  };
  const pairBy = (keyOf: (value: JsonValue) => string | undefined) => {
    const indexes = new Map<string, number[]>();
    for (const index of [...unused].reverse()) {
      const value = before[index];
      const key = value === undefined ? undefined : keyOf(value);
      if (key === undefined) continue;
      const sharing = indexes.get(key);
      if (sharing) sharing.push(index);
      else indexes.set(key, [index]);
    }
    for (const [position, value] of added.entries()) {
      if (sources.has(position)) continue;
      const key = keyOf(value);
      if (key !== undefined) pair(position, indexes.get(key)?.pop());
    }
  };
  // One changed element is by far the most common case and needs no search.
  if (unused.size && added.length && (unused.size > 1 || added.length > 1)) {
    pairBy((value) => JSON.stringify(value));
    pairBy(identityOf);
  }
  const open = [...added.keys()].filter((position) => !sources.has(position));
  if (open.length === unused.size) {
    const rest = [...unused];
    for (const [order, position] of open.entries()) pair(position, rest[order]);
  }
  for (const [position, value] of added.entries()) {
    const index = sources.get(position);
    if (index === undefined) {
      steps.push({ v: value });
      continue;
    }
    const patch = diffJson(before[index], value);
    if (!patch) keep(index, 1);
    else if ("v" in patch) steps.push(patch);
    else steps.push({ i: index, p: patch });
  }
  keep(before.length - end, end);
  return steps;
}

/** What turns `before` into `after`, or nothing when they are the same JSON. */
export function diffJson(before: Json, after: JsonValue): Patch | undefined {
  if (before === after) return undefined;
  if (isArray(before) && isArray(after)) {
    const steps = diffArrays(before, after);
    return steps && { a: steps };
  }
  if (!isObject(before) || !isObject(after)) return { v: after };
  const changed: [string, Patch][] = [];
  for (const [key, member] of definedEntries(after)) {
    const patch = Object.hasOwn(before, key) ? diffJson(before[key], member) : { v: member };
    if (patch) changed.push([key, patch]);
  }
  const removed = definedEntries(before)
    .map(([key]) => key)
    .filter((key) => !Object.hasOwn(after, key) || after[key] === undefined);
  if (!changed.length && !removed.length) return undefined;
  return { o: Object.fromEntries(changed), ...(removed.length ? { d: removed } : null) };
}

const malformed = (): never => {
  throw new Error("Malformed change record");
};
const isIndex = (value: Json): value is number => Number.isInteger(value) && Number(value) >= 0;

function applyStep(before: readonly JsonValue[], step: JsonValue): readonly JsonValue[] {
  if (isArray(step)) {
    const [from, count] = step;
    if (!isIndex(from) || !isIndex(count) || from + count > before.length) return malformed();
    return before.slice(from, from + count);
  }
  if (!isObject(step)) return malformed();
  if (step.v !== undefined) return [step.v];
  if (!isIndex(step.i) || step.i >= before.length) return malformed();
  return [applyPatch(before[step.i], step.p)];
}

/** Applies a patch that was read back from disk. Unchanged parts are shared with `before`. */
export function applyPatch(before: Json, patch: Json): JsonValue {
  if (!isObject(patch)) return malformed();
  if (patch.v !== undefined) return patch.v;
  if (isArray(patch.a))
    return isArray(before) ? patch.a.flatMap((step) => applyStep(before, step)) : malformed();
  const removed = patch.d ?? [];
  if (!isObject(patch.o) || !isObject(before) || !isArray(removed)) return malformed();
  // Entries, not assignment: a member named `__proto__` stays an ordinary member.
  const members = new Map(Object.entries(before));
  for (const key of removed) {
    if (!isString(key)) return malformed();
    members.delete(key);
  }
  for (const [key, change] of Object.entries(patch.o))
    members.set(key, applyPatch(members.get(key), change));
  return Object.fromEntries(members);
}
