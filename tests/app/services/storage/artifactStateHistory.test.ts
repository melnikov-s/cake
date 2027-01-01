import { describe, expect, it } from "vitest";
import { decodeArtifactLineageId } from "../../../../src/contracts/artifacts/artifact-lineage";
import {
  editArtifactState,
  type ArtifactState,
  type ArtifactStateEdit,
} from "../../../../src/contracts/artifacts/artifact-state";
import { ArtifactStateHistory } from "../../../../src/services/storage/artifactStateHistory";

const lineageId = decodeArtifactLineageId("board");
type Value = ArtifactState["value"];
const set = (path: string, value: Value): ArtifactStateEdit => ({ op: "set", path, value });

/** Saves like the storage does, and keeps every version to compare with. */
function saved(history: ArtifactStateHistory, first: Value, id = lineageId) {
  const versions: ArtifactState[] = [{ lineageId: id, version: 1, value: first }];
  const current = () => versions.at(-1)!;
  const next = (value: Value) =>
    versions.push({ lineageId: id, version: current().version + 1, value });
  return {
    versions,
    current,
    edit(edits: ArtifactStateEdit[], writer?: string) {
      history.remember(current(), { edits, ...(writer && { writer }) });
      next(editArtifactState(current().value, edits).value);
    },
    replace(value: Value) {
      history.remember(current());
      next(value);
    },
  };
}

describe("artifact state history", () => {
  it("restores every version and the edits between two of them", () => {
    const history = new ArtifactStateHistory();
    const board = saved(history, { n: 0, log: [] });
    for (let n = 1; n <= 450; n += 1)
      if (n === 200) board.replace({ n, log: ["replaced"] });
      else board.edit([set("/n", n), set("/log/-", { n })]);
    const current = board.current();
    for (const { version, value } of board.versions.slice(0, -1))
      expect(history.base(current, version, undefined)).toEqual(value);
    for (const known of board.versions) {
      const since = history.since(current, known.version);
      if ("edits" in since)
        expect(editArtifactState(known.value, since.edits).value).toEqual(current.value);
      else expect(since).toBe(current);
      // Nobody can get from before the whole save to after it with edits.
      if (known.version <= 200) expect(since).toBe(current);
    }
    expect(history.since(current, current.version)).toMatchObject({ edits: [] });
    expect(history.since(current, 449)).toMatchObject({ since: 449, version: 451 });
  });

  it("knows nothing about versions it did not see, such as those before a restart", () => {
    const history = new ArtifactStateHistory();
    const current: ArtifactState = { lineageId, version: 5, value: "now" };
    expect(history.base(current, 4, "me")).toBeUndefined();
    expect(history.since(current, 4)).toBe(current);
    expect(history.since(current, 5)).toBe(current);
    expect(history.since(current, 9)).toBe(current);
    // Before the first save every copy showed its own initial value.
    expect(history.base(current, 0, "me", "initial")).toBe("initial");
    history.remember({ ...current, version: 2 });
    history.remember({ ...current, version: 4, value: "later" });
    expect(history.base(current, 2, "me")).toBeUndefined();
    expect(history.base(current, 4, "me")).toBe("later");
  });

  it("forgets deleted widgets, and the oldest versions first when it is full", () => {
    const history = new ArtifactStateHistory(5_000);
    const other = saved(history, "x".repeat(2_000), decodeArtifactLineageId("other"));
    other.replace("y".repeat(2_000));
    const board = saved(history, "a".repeat(1_500));
    for (const letter of ["b", "c", "d", "e"]) board.replace(letter.repeat(1_500));
    expect(history.base(other.current(), 1, undefined)).toBeUndefined();
    expect(history.base(board.current(), 1, undefined)).toBeUndefined();
    expect(history.base(board.current(), 4, undefined)).toBe("d".repeat(1_500));
    history.keepOnly(new Set());
    expect(history.base(board.current(), 4, undefined)).toBeUndefined();
    // One state that is larger than the limit still keeps its last version.
    const large = saved(history, "l".repeat(9_000));
    large.edit([set("", "m")]);
    expect(history.base(large.current(), 1, undefined)).toBe("l".repeat(9_000));
  });

  it("adds a writer's own later saves to the version that they started from", () => {
    const history = new ArtifactStateHistory();
    const board = saved(history, { cards: [{ id: "a", text: "" }], other: 0 });
    board.edit([set("/cards/0/text", "a")], "me");
    board.edit([set("/cards", [{ id: "new" }, { id: "a", text: "a" }])], "you");
    board.edit([set("/cards/1/text", "ab")], "me");
    board.edit([set("/other", 1)]);
    expect(history.base(board.current(), 1, "me")).toEqual({
      cards: [{ id: "a", text: "ab" }],
      other: 0,
    });
    expect(history.base(board.current(), 1, "you")).toBeUndefined();
    expect(history.base(board.current(), 1, undefined)).toEqual(board.versions[0]!.value);
  });
});
