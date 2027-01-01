import { Predicate, Schema } from "effect";
import type { JsonObject } from "../serialization/json-contract";
import { ArtifactLineageId } from "./artifact-lineage";
import { applyStateEdit, statePointerKeys } from "./artifact-state-edit";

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
export type ArtifactStateEdit = typeof ArtifactStateEdit.Type;
export const ArtifactStateUpdate = Schema.Struct({
  lineageId: ArtifactLineageId,
  expectedVersion: ArtifactStateVersion,
  edits: Schema.Array(ArtifactStateEdit).check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
});
export type ArtifactStateUpdate = typeof ArtifactStateUpdate.Type;
/** An update by an open copy of the widget. */
export const ArtifactStateViewUpdate = Schema.Struct({
  ...ArtifactStateUpdate.fields,
  /** What the copy shows as long as nothing was saved. Edits at version 0 are edits of this. */
  initial: Schema.optionalKey(ArtifactStateValue),
  /** The same for all updates of one copy, whose own earlier updates never clash with later ones. */
  writer: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
});
export type ArtifactStateViewUpdate = typeof ArtifactStateViewUpdate.Type;
/** What leads from the state at `since` to the one at `version`, for a reader that has the former. */
export const ArtifactStateEdits = Schema.Struct({
  lineageId: ArtifactLineageId,
  version: ArtifactStateVersion,
  since: ArtifactStateVersion,
  edits: Schema.Array(ArtifactStateEdit),
});
export type ArtifactStateEdits = typeof ArtifactStateEdits.Type;
/** For a reader that says which version it has. */
export const ArtifactStateSince = Schema.Union([ArtifactState, ArtifactStateEdits]);
export type ArtifactStateSince = typeof ArtifactStateSince.Type;
export const ArtifactStateKnownVersion = Schema.optionalKey(ArtifactStateVersion);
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
    /** The path of the edit whose place somebody else changed too. */
    path: Schema.optionalKey(Schema.String),
  },
) {
  override get message() {
    if (this.path !== undefined)
      return `${this.path || "The saved data"} has changed since version ${this.expectedVersion}. Nothing was saved. Read the current state of artifact "${this.lineageId}", version ${this.actualVersion}, before you decide whether to repeat the change.`;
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

const detached = (value: StateValue): StateValue => JSON.parse(JSON.stringify(value));
/** Refuses what is no JSON or too large. */
const checked = Schema.decodeUnknownSync(ArtifactStateValue);

/** JSON-pointer edits are applied sequentially to a detached value; failure changes nothing. */
export function editArtifactState(value: StateValue, edits: ArtifactStateUpdate["edits"]) {
  /** In the order of the edits. Each path is where its edit found or put the value. */
  const changes: ArtifactStateChange[] = [];
  let result = detached(value);
  for (const edit of edits)
    result = applyStateEdit(result, edit, statePointerKeys(edit.path), (...change) =>
      changes.push(stateChange(...change)),
    );
  return { value: checked(result), changes };
}

const entryId = (value: StateValue | undefined) => {
  if (value === undefined || !isStateObject(value) || !Object.hasOwn(value, "id")) return undefined;
  const { id } = value;
  return Predicate.isString(id) || Predicate.isNumber(id) ? id : undefined;
};
const only = (list: readonly StateValue[], id: string | number) => {
  const at = list.findIndex((entry) => entryId(entry) === id);
  return at >= 0 && list.findLastIndex((entry) => entryId(entry) === id) === at ? at : undefined;
};

/**
 * Applies edits that were written for `mine` also to `theirs`, which somebody else has changed
 * since. Changes both in place, step by step, so that each edit meets what the earlier ones left.
 *
 * An edit goes through only if its place is the same in both. An entry of a list is found by its
 * `id`; without one, a position means nothing once the list has changed.
 */
export function carryStateEdits(
  start: { readonly mine: StateValue; readonly theirs: StateValue },
  edits: ArtifactStateUpdate["edits"],
  changed?: Parameters<typeof applyStateEdit>[3],
):
  | { readonly clash: string }
  | {
      readonly mine: StateValue;
      readonly theirs: StateValue;
      readonly edits: ArtifactStateEdit[];
    } {
  let { mine, theirs } = start;
  const equalLists = new WeakMap<object, StateValue>();
  const counterpart = (
    list: readonly StateValue[],
    other: readonly StateValue[],
    index: number,
  ): number | undefined => {
    const id = entryId(list[index]);
    if (id !== undefined && only(list, id) === index) {
      const at = only(other, id);
      if (at !== undefined) return at;
    }
    // Both get the same edits from here on, so equal lists stay equal.
    if (equalLists.get(list) !== other && !same(list, other)) return undefined;
    equalLists.set(list, other);
    return index;
  };
  /** The edit's path in `theirs`, or undefined if that is not the same place any more. */
  const placeInTheirs = (edit: ArtifactStateUpdate["edits"][number], keys: readonly string[]) => {
    let path = "";
    let ours: StateValue | undefined = mine;
    let other: StateValue | undefined = theirs;
    for (const [depth, key] of keys.entries()) {
      if (ours === undefined || other === undefined || entryId(ours) !== entryId(other))
        return undefined;
      if (Array.isArray(ours) && Array.isArray(other)) {
        const list: readonly StateValue[] = other;
        const puts =
          depth === keys.length - 1 && edit.op === "set" ? entryId(edit.value) : undefined;
        const taken = (except?: number) =>
          puts !== undefined &&
          list.some((entry, position) => position !== except && entryId(entry) === puts);
        if (
          depth === keys.length - 1 &&
          edit.op === "set" &&
          (key === "-" || Number(key) === ours.length)
        )
          return taken() ? undefined : `${path}/-`;
        const index = Number(key);
        const at = counterpart(ours, list, index);
        if (at === undefined || taken(at)) return undefined;
        path = statePointer(path, at);
        ours = ours[index];
        other = list[at];
      } else if (isStateObject(ours) && isStateObject(other)) {
        path = statePointer(path, key);
        ours = Object.hasOwn(ours, key) ? ours[key] : undefined;
        other = Object.hasOwn(other, key) ? other[key] : undefined;
      } else return undefined;
    }
    if (ours === undefined || other === undefined) return ours === other ? path : undefined;
    return same(ours, other) ? path : undefined;
  };
  const carried: ArtifactStateEdit[] = [];
  for (const edit of edits) {
    const keys = statePointerKeys(edit.path);
    const path = placeInTheirs(edit, keys);
    // An edit that is wrong by itself fails here with its own reason.
    mine = applyStateEdit(mine, edit, keys);
    if (path === undefined) return { clash: edit.path };
    const moved = { ...edit, path };
    theirs = applyStateEdit(theirs, moved, statePointerKeys(path), changed);
    carried.push(moved);
  }
  return { mine, theirs, edits: carried };
}

/** Edits for `base`, applied to the `current` state of somebody who changed it meanwhile. */
export function mergeArtifactStateEdits(
  base: StateValue,
  current: StateValue,
  edits: ArtifactStateUpdate["edits"],
) {
  const changes: ArtifactStateChange[] = [];
  const merged = carryStateEdits(
    { mine: detached(base), theirs: detached(current) },
    edits,
    (...change) => changes.push(stateChange(...change)),
  );
  if ("clash" in merged) return merged;
  return { value: checked(merged.theirs), changes, edits: merged.edits };
}
