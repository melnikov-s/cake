import { Predicate, Schema } from "effect";
import type { JsonObject } from "../serialization/json-contract";
import { ArtifactLineageId } from "./artifact-lineage";

/** A single current JSON value, independent of immutable artifact revisions. */
const ArtifactStateVersion = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThan(Number.MAX_SAFE_INTEGER),
);
const ArtifactStateValue = Schema.Json.check(
  Schema.makeFilter(
    (value) =>
      new TextEncoder().encode(JSON.stringify(value)).byteLength <= 16_777_216 ||
      "Artifact state exceeds 16 MiB",
  ),
);
export const ArtifactState = Schema.Struct({
  lineageId: ArtifactLineageId,
  version: ArtifactStateVersion,
  value: ArtifactStateValue,
});
export type ArtifactState = typeof ArtifactState.Type;
export const ArtifactStagedState = Schema.Struct({
  expectedVersion: ArtifactStateVersion,
  value: ArtifactStateValue,
});
export type ArtifactStagedState = typeof ArtifactStagedState.Type;
export const ArtifactStateReplacement = Schema.Struct({
  lineageId: ArtifactLineageId,
  expectedVersion: ArtifactStateVersion,
  value: ArtifactStateValue,
});
export type ArtifactStateReplacement = typeof ArtifactStateReplacement.Type;
export const ArtifactStateEdit = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("set"),
    path: Schema.String.check(Schema.isMaxLength(4096)),
    value: ArtifactStateValue,
  }),
  Schema.Struct({
    op: Schema.Literal("remove"),
    path: Schema.String.check(Schema.isMaxLength(4096)),
  }),
]);
export const ArtifactStateUpdate = Schema.Struct({
  lineageId: ArtifactLineageId,
  expectedVersion: ArtifactStateVersion,
  edits: Schema.Array(ArtifactStateEdit).check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
});
export type ArtifactStateUpdate = typeof ArtifactStateUpdate.Type;
export class ArtifactStateError extends Schema.TaggedError<ArtifactStateError>()(
  "ArtifactStateError",
  {
    message: Schema.String,
  },
) {}
export class ArtifactStateConflict extends Schema.TaggedError<ArtifactStateConflict>()(
  "ArtifactStateConflict",
  {
    lineageId: ArtifactLineageId,
    expectedVersion: ArtifactStateVersion,
    actualVersion: ArtifactStateVersion,
  },
) {
  override get message() {
    return `Artifact "${this.lineageId}" state is at version ${this.actualVersion}, not ${this.expectedVersion}. Read the current state and retry.`;
  }
}

type StateValue = typeof ArtifactStateValue.Type;
/** Every value here is JSON already, so this does not check what the object holds. */
export const isStateObject = (value: StateValue): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

const maximumPreviousCharacters = 200;
const ArtifactStateChange = Schema.Struct({
  path: Schema.String,
  change: Schema.Literals(["added", "changed", "removed", "unchanged"]),
  /** The value before. Left out when it is long. */
  was: Schema.optionalKey(Schema.Json),
});
export interface ArtifactStateChange extends Schema.Schema.Type<typeof ArtifactStateChange> {}

/** What an agent gets for a save: it knows the values that it sent. */
export const ArtifactStateReceipt = Schema.Struct({
  lineageId: ArtifactLineageId,
  version: ArtifactStateVersion,
  changes: Schema.Array(ArtifactStateChange),
  /** How many more there are than `changes` lists. */
  moreChanges: Schema.optionalKey(Schema.Int),
});
export interface ArtifactStateReceipt extends Schema.Schema.Type<typeof ArtifactStateReceipt> {}

const maximumChangesCharacters = 8_000;
export function artifactStateReceipt(
  { lineageId, version }: Pick<ArtifactState, "lineageId" | "version">,
  changes: readonly ArtifactStateChange[],
): ArtifactStateReceipt {
  let characters = 0;
  const cut = changes.findIndex((change) => {
    characters += JSON.stringify(change).length;
    return characters > maximumChangesCharacters;
  });
  return {
    lineageId,
    version,
    changes: cut < 0 ? changes : changes.slice(0, cut),
    ...(cut < 0 ? null : { moreChanges: changes.length - cut }),
  };
}

const same = (left: StateValue, right: StateValue) =>
  left === right || JSON.stringify(left) === JSON.stringify(right);

/** `undefined` stands for a place that has no value. */
function stateChange(
  path: string,
  before: StateValue | undefined,
  after: StateValue | undefined,
): ArtifactStateChange {
  if (before === undefined) return { path, change: "added" };
  return {
    path,
    change: after === undefined ? "removed" : same(before, after) ? "unchanged" : "changed",
    ...(JSON.stringify(before).length > maximumPreviousCharacters ? null : { was: before }),
  };
}

export const statePointer = (parent: string, key: string | number) =>
  `${parent}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;

export function statePointerKeys(path: string): string[] {
  if (path === "") return [];
  if (!path.startsWith("/") || /~(?![01])/u.test(path)) throw new Error("Invalid JSON pointer");
  return path
    .slice(1)
    .split("/")
    .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/**
 * Where two states differ, as deep as both have the same kind of container. What was put into or
 * taken out of one place of an array is one change per item, not a change of all that follow.
 */
export function compareArtifactState(
  before: StateValue,
  after: StateValue,
  path = "",
): ArtifactStateChange[] {
  if (same(before, after)) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    const shorter = Math.min(before.length, after.length);
    let start = 0;
    while (start < shorter && same(before[start]!, after[start]!)) start += 1;
    let end = 0;
    while (end < shorter - start && same(before.at(-1 - end)!, after.at(-1 - end)!)) end += 1;
    const removed = before.slice(start, before.length - end);
    const added = after.slice(start, after.length - end);
    return Array.from({ length: Math.max(removed.length, added.length) }, (_, index) =>
      compareEntry(statePointer(path, start + index), removed[index], added[index]),
    ).flat();
  }
  if (isStateObject(before) && isStateObject(after))
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) =>
      compareEntry(
        statePointer(path, key),
        Object.hasOwn(before, key) ? before[key] : undefined,
        Object.hasOwn(after, key) ? after[key] : undefined,
      ),
    );
  return [stateChange(path, before, after)];
}
const compareEntry = (
  path: string,
  before: StateValue | undefined,
  after: StateValue | undefined,
) =>
  before === undefined || after === undefined
    ? [stateChange(path, before, after)]
    : compareArtifactState(before, after, path);

/** JSON-pointer edits are applied sequentially to a detached value; failure changes nothing. */
export function editArtifactState(value: StateValue, edits: ArtifactStateUpdate["edits"]) {
  /** In the order of the edits. Each path is where its edit found or put the value. */
  const changes: ArtifactStateChange[] = [];
  let result = Schema.decodeUnknownSync(Schema.fromJsonString(ArtifactStateValue))(
    JSON.stringify(value),
  );
  for (const edit of edits) {
    if (edit.path === "") {
      if (edit.op === "remove")
        throw new Error("Cannot remove the state root; replace with null instead");
      changes.push(stateChange("", result, edit.value));
      result = Schema.decodeUnknownSync(Schema.fromJsonString(ArtifactStateValue))(
        JSON.stringify(edit.value),
      );
      continue;
    }
    const keys = statePointerKeys(edit.path);
    let parent = result;
    for (const key of keys.slice(0, -1)) {
      if (Array.isArray(parent)) {
        const child = parent[Number(key)];
        if (!Object.hasOwn(parent, key) || child === undefined)
          throw new Error(`Missing JSON pointer parent: ${edit.path}`);
        parent = child;
      } else {
        if (!isStateObject(parent) || !Object.hasOwn(parent, key))
          throw new Error(`Missing JSON pointer parent: ${edit.path}`);
        const child = parent[key];
        if (child === undefined) throw new Error(`Missing JSON pointer parent: ${edit.path}`);
        parent = child;
      }
    }
    const key = keys.at(-1)!;
    if (Array.isArray(parent)) {
      const index =
        key === "-" && edit.op === "set"
          ? parent.length
          : /^(0|[1-9][0-9]*)$/u.test(key)
            ? Number(key)
            : -1;
      if (index < 0 || index > parent.length || (edit.op === "remove" && index === parent.length))
        throw new Error(`Invalid array index: ${edit.path}`);
      changes.push(
        stateChange(
          key === "-" ? `${edit.path.slice(0, -1)}${index}` : edit.path,
          parent[index],
          edit.op === "remove" ? undefined : edit.value,
        ),
      );
      if (edit.op === "remove") parent.splice(index, 1);
      else parent[index] = edit.value;
    } else {
      if (!isStateObject(parent))
        throw new Error(`Non-container JSON pointer parent: ${edit.path}`);
      const known = Object.hasOwn(parent, key);
      if (edit.op === "remove" && !known) throw new Error(`Missing JSON pointer: ${edit.path}`);
      changes.push(
        stateChange(
          edit.path,
          known ? parent[key] : undefined,
          edit.op === "remove" ? undefined : edit.value,
        ),
      );
      if (edit.op === "remove") {
        Reflect.deleteProperty(parent, key);
      } else
        Object.defineProperty(parent, key, {
          value: edit.value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
    }
  }
  return { value: Schema.decodeUnknownSync(ArtifactStateValue)(result), changes };
}
