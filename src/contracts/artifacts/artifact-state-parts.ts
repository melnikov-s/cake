import { Predicate, Schema } from "effect";
import type { JsonValue } from "../serialization/json-contract";
import { ArtifactLineageId } from "./artifact-lineage";
import { ArtifactState, ArtifactStateError, isStateObject, statePointer } from "./artifact-state";
import { statePointerKeys } from "./artifact-state-edit";

/** What an agent reads of a result before Cake cuts it. */
export const maximumAgentResultCharacters = 24_000;
/** A page stays below that, with room for its other fields. */
const pageCharacters = 20_000;
/** Below the limit for one result to a program. */
const maximumResultBytes = 1_000_000;

export const ArtifactStateRead = Schema.Struct({
  lineageId: ArtifactLineageId,
  path: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(4096)).annotate({
      description: "JSON pointer to the part to read, such as /elements/3. Omit for the root.",
    }),
  ),
  fields: Schema.optionalKey(
    Schema.Array(Schema.String).check(Schema.isMinLength(1), Schema.isMaxLength(100)).annotate({
      description: "Only these fields: of each entry of an array, or of the object at path.",
    }),
  ),
  offset: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "First entry of an array or object, or first character of a string.",
    }),
  ),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description: "Most entries or characters. A page also ends when it gets long.",
    }),
  ),
});
export type ArtifactStateRead = typeof ArtifactStateRead.Type;

const identity = { lineageId: ArtifactLineageId, version: ArtifactState.fields.version };
const page = {
  total: Schema.Int,
  offset: Schema.Int,
  nextOffset: Schema.optionalKey(Schema.Int),
};
const ArtifactStatePart = Schema.Struct({
  ...identity,
  path: Schema.String,
  value: Schema.Json,
  total: Schema.optionalKey(page.total),
  offset: Schema.optionalKey(page.offset),
  nextOffset: page.nextOffset,
});
const ArtifactStatePage = Schema.Struct({
  ...identity,
  path: Schema.String,
  ...page,
  /** By array index or object key, so each name completes the JSON pointer of its entry. */
  items: Schema.Record(Schema.String, Schema.Json),
});
const StateRow = Schema.Struct({
  path: Schema.String,
  type: Schema.optionalKey(Schema.Literals(["object", "array", "string"])),
  count: Schema.optionalKey(Schema.Int),
  characters: Schema.optionalKey(Schema.Int),
  /** What the entries have. */
  fields: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  moreFields: Schema.optionalKey(Schema.Int),
  entries: Schema.optionalKey(Schema.String),
  start: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.Json),
});
interface StateRow extends Schema.Schema.Type<typeof StateRow> {}
const ArtifactStateOverview = Schema.Struct({
  ...identity,
  path: Schema.String,
  /** Of the JSON of everything at `path`. */
  characters: Schema.Int,
  structure: Schema.Array(StateRow),
  notShown: Schema.optionalKey(Schema.Int),
  readOn: Schema.String,
});
/** The first that fits is used, so the one with the fewest fields comes last. */
export const ArtifactStateReadResult = Schema.Union([
  ArtifactStateOverview,
  ArtifactStatePage,
  ArtifactStatePart,
  ArtifactState,
]);
export type ArtifactStateReadResult = typeof ArtifactStateReadResult.Type;

const isArray = (value: JsonValue): value is readonly JsonValue[] => Array.isArray(value);
const size = (value: JsonValue | ArtifactStateReadResult) => JSON.stringify(value).length;
const some = (names: readonly string[]) =>
  `${names.slice(0, 40).join(", ")}${names.length > 40 ? `, and ${names.length - 40} more` : ""}`;
const fail = (message: string) => new ArtifactStateError({ message });

function valueAt(root: JsonValue, path: string): JsonValue {
  let value = root;
  let reached = "";
  let keys: string[];
  try {
    keys = statePointerKeys(path);
  } catch {
    throw fail(`"${path}" is not a JSON pointer. Example: /elements/3`);
  }
  for (const key of keys) {
    if (isArray(value)) {
      const next = /^(0|[1-9][0-9]*)$/u.test(key) ? value[Number(key)] : undefined;
      if (next === undefined)
        throw fail(`The state has no ${path}: "${reached}" is an array of ${value.length}.`);
      value = next;
    } else if (isStateObject(value)) {
      if (!Object.hasOwn(value, key))
        throw fail(`The state has no ${path}: "${reached}" has ${some(Object.keys(value))}.`);
      value = value[key]!;
    } else throw fail(`The state has no ${path}: "${reached}" is a single value.`);
    reached = statePointer(reached, key);
  }
  return value;
}

function stringPage(value: string, offset: number, limit: number) {
  let end = Math.min(value.length, offset + limit);
  // Escapes make the JSON longer than the text.
  while (end > offset + 1 && JSON.stringify(value.slice(offset, end)).length > pageCharacters)
    end = offset + Math.floor((end - offset) * 0.8);
  if (end > offset + 1 && end < value.length && /[\uD800-\uDBFF]/u.test(value[end - 1]!)) end -= 1;
  return {
    value: value.slice(offset, end),
    total: value.length,
    offset,
    ...(end < value.length ? { nextOffset: end } : null),
  };
}

/** One part of the state: a value, or a page of an array, of an object or of a long string. */
export function readArtifactStatePart(
  state: ArtifactState,
  { path = "", fields, offset, limit }: Omit<ArtifactStateRead, "lineageId">,
): ArtifactStateReadResult {
  const target = valueAt(state.value, path);
  const { lineageId, version } = state;
  const place = { lineageId, version, path };
  const paged = offset !== undefined || limit !== undefined;
  const start = offset ?? 0;
  if (Predicate.isString(target) && paged)
    return { ...place, ...stringPage(target, start, limit ?? target.length) };
  if (!isArray(target) && !isStateObject(target)) {
    if (fields || paged) throw fail(`"${path}" is a single value. Read it with path only.`);
    return { ...place, value: target };
  }
  const entries = Object.entries(target);
  const ofEntries = isArray(target) || paged;
  const owners = (ofEntries ? Object.values(target) : [target]).filter(isStateObject);
  const unknown = fields?.filter((field) => !owners.some((owner) => Object.hasOwn(owner, field)));
  if (unknown?.length && entries.length)
    throw fail(
      `Nothing at "${path}" has ${some(unknown)}. Fields: ${some([...new Set(owners.flatMap(Object.keys))])}.`,
    );
  const select = (value: JsonValue): JsonValue =>
    fields && isStateObject(value)
      ? Object.fromEntries(
          fields
            .filter((field) => Object.hasOwn(value, field))
            .map((field) => [field, value[field]!]),
        )
      : value;
  if (!fields && !paged) return path === "" ? state : { ...place, value: target };
  if (!ofEntries) return { ...place, value: select(target) };
  const items: Array<[string, JsonValue]> = [];
  let characters = 0;
  for (const [key, entry] of entries.slice(start, start + (limit ?? entries.length))) {
    const value = select(entry);
    characters += key.length + 4 + size(value);
    // One entry at least, or a page could never get past a long one.
    if (items.length && characters > pageCharacters) break;
    items.push([key, value]);
  }
  const next = start + items.length;
  return {
    ...place,
    total: entries.length,
    offset: start,
    ...(next < entries.length ? { nextOffset: next } : null),
    items: Object.fromEntries(items),
  };
}

const inlineCharacters = 200;
const maximumRows = 60;
const maximumStructureCharacters = 10_000;
/** An object with more keys than this holds entries under keys, like an array under numbers. */
const maximumRecordKeys = 40;
const maximumFields = 60;

const typeName = (value: JsonValue) => {
  if (value === null) return "null";
  if (isArray(value)) return "array";
  if (Predicate.isString(value)) return "string";
  if (Predicate.isNumber(value)) return "number";
  return Predicate.isBoolean(value) ? "boolean" : "object";
};

/** What the entries have under one field, such as `text ×74, arrow ×48`. */
function fieldSummary(values: readonly JsonValue[], count: number) {
  const counts = new Map<string, number>();
  const add = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  if (values.length > 1 && values.every((value) => Predicate.isString(value) && value.length <= 24))
    for (const value of values) add(String(value) || '""');
  const telling = counts.size > 0 && counts.size <= 8 && counts.size < values.length;
  if (!telling) {
    counts.clear();
    for (const value of values) add(typeName(value));
  }
  const longest = values.reduce<number>((most, value) => Math.max(most, size(value)), 0);
  return [
    [...counts]
      .map(([name, times]) => (telling ? `${name} ×${times}` : name))
      .join(telling ? ", " : " or "),
    ...(values.length < count ? [`in ${values.length}`] : []),
    ...(longest > 1_000 ? [`up to ${longest} characters`] : []),
  ].join("; ");
}

function entriesSummary(
  entries: readonly JsonValue[],
): Pick<StateRow, "fields" | "moreFields" | "entries"> {
  const objects = entries.filter(isStateObject);
  if (!objects.length) return { entries: fieldSummary(entries, entries.length) };
  const names = [...new Set(objects.flatMap(Object.keys))];
  const shown = names.slice(0, maximumFields);
  return {
    ...(objects.length < entries.length
      ? { entries: fieldSummary(entries, entries.length) }
      : null),
    fields: Object.fromEntries(
      shown.map((name): [string, string] => [
        name,
        fieldSummary(
          objects.filter((entry) => Object.hasOwn(entry, name)).map((entry) => entry[name]!),
          objects.length,
        ),
      ]),
    ),
    ...(names.length > shown.length ? { moreFields: names.length - shown.length } : null),
  };
}

const tellingFields = ["id", "type", "kind", "name", "title", "label", "text"];

/** What a large state holds and how long each part is, instead of the start of its JSON. */
function stateOverview(
  { lineageId, version, path }: { lineageId: ArtifactLineageId; version: number; path: string },
  value: JsonValue,
): ArtifactStateReadResult {
  const structure: StateRow[] = [];
  const waiting: Array<[string, JsonValue]> = [[path, value]];
  let characters = 0;
  let largest: { path: string; characters: number; fields: readonly string[] } | undefined;
  while (
    waiting.length &&
    structure.length < maximumRows &&
    characters < maximumStructureCharacters
  ) {
    const [at, part] = waiting.shift()!;
    const length = size(part);
    let row: StateRow;
    if (
      length <= inlineCharacters ||
      Predicate.isNumber(part) ||
      Predicate.isBoolean(part) ||
      part === null
    )
      row = { path: at, value: part };
    else if (Predicate.isString(part))
      row = { path: at, type: "string", characters: part.length, start: part.slice(0, 80) };
    else if (isArray(part) || Object.keys(part).length > maximumRecordKeys) {
      const entries = Object.values(part);
      const summary = entriesSummary(entries);
      row = {
        path: at,
        type: isArray(part) ? "array" : "object",
        count: entries.length,
        characters: length,
        ...(isArray(part)
          ? null
          : { start: Object.keys(part).slice(0, 3).join(", ").slice(0, 80) }),
        ...summary,
      };
      if (!largest || length > largest.characters) {
        const names = Object.keys(summary.fields ?? {});
        const telling = tellingFields.filter((name) => names.includes(name));
        largest = {
          path: at,
          characters: length,
          fields: telling.length ? telling : names.slice(0, 3),
        };
      }
    } else {
      const children = Object.entries(part);
      row = { path: at, type: "object", count: children.length, characters: length };
      waiting.push(
        ...children.map(([key, child]): [string, JsonValue] => [statePointer(at, key), child]),
      );
    }
    structure.push(row);
    characters += JSON.stringify(row).length;
  }
  const example = largest
    ? {
        lineageId,
        path: largest.path,
        ...(largest.fields.length ? { fields: largest.fields } : { limit: 20 }),
      }
    : { lineageId, path: structure.at(-1)!.path, offset: 0 };
  return {
    lineageId,
    version,
    path,
    characters: size(value),
    structure,
    ...(waiting.length ? { notShown: waiting.length } : null),
    readOn: `This is an overview. Read a part with path (JSON pointer), fields, offset and limit, for example ${JSON.stringify(example)}. To change values you need only their paths and this version, not the whole state: artifacts.state.update.`,
  };
}

function overviewOf(result: ArtifactStateReadResult): ArtifactStateReadResult {
  if ("structure" in result) return result;
  if ("value" in result) return stateOverview({ path: "", ...result }, result.value);
  const [entry] = Object.entries(result.items);
  return entry
    ? stateOverview({ ...result, path: statePointer(result.path, entry[0]) }, entry[1])
    : result;
}

/** A program gets the values themselves, as long as one result can carry them. */
export const artifactStateForPrograms = (result: ArtifactStateReadResult) =>
  new TextEncoder().encode(JSON.stringify(result)).byteLength > maximumResultBytes
    ? overviewOf(result)
    : result;

export const artifactStateForAgent = (result: ArtifactStateReadResult) =>
  size(result) > maximumAgentResultCharacters ? overviewOf(result) : result;
