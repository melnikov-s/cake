import { describe, expect, it } from "vitest";
import {
  editArtifactState,
  mergeArtifactStateEdits,
  type ArtifactStateEdit,
} from "../../../src/contracts/artifacts/artifact-state";
import type { JsonValue } from "../../../src/contracts/serialization/json-contract";

const set = (path: string, value: JsonValue): ArtifactStateEdit => ({ op: "set", path, value });
const remove = (path: string): ArtifactStateEdit => ({ op: "remove", path });
const merge = (base: JsonValue, current: JsonValue, ...edits: ArtifactStateEdit[]) => {
  const result = mergeArtifactStateEdits(base, current, edits);
  return "clash" in result ? { clash: result.clash } : result.value;
};

describe("edits that were written for an older state", () => {
  it("takes a list without IDs as one place, except for new entries at its end", () => {
    const base = { rows: ["a", "b", "c"], other: 1 };
    expect(merge(base, { ...base, other: 2 }, set("/rows/1", "B"))).toEqual({
      rows: ["a", "B", "c"],
      other: 2,
    });
    // Nobody can tell which entry position 1 was.
    for (const rows of [
      ["new", "a", "b", "c"],
      ["b", "c"],
      ["b", "a", "c"],
      ["a", "b", "x"],
    ]) {
      expect(merge(base, { ...base, rows }, set("/rows/1", "B"))).toEqual({ clash: "/rows/1" });
      expect(merge(base, { ...base, rows }, remove("/rows/1"))).toEqual({ clash: "/rows/1" });
      // Position 3 was behind the last entry, where somebody else's entry can be now.
      for (const end of ["/rows/3", "/rows/-"])
        expect(merge(base, { ...base, rows }, set(end, "mine"))).toEqual({
          rows: [...rows, "mine"],
          other: 1,
        });
    }
  });

  it("does not trust IDs that do not name exactly one entry", () => {
    const base: JsonValue[] = [{ id: 1 }, { id: 1 }, { id: 2 }, {}];
    expect(merge(base, [{ id: 0 }, ...base], set("/1/x", 1))).toEqual({ clash: "/1/x" });
    expect(merge(base, [{ id: 0 }, ...base], set("/3/x", 1))).toEqual({ clash: "/3/x" });
    expect(merge(base, [...base, { id: 2 }], set("/2/x", 1))).toEqual({ clash: "/2/x" });
    expect(merge(base, [{ id: "2" }, { id: 1 }], set("/2/x", 1))).toEqual({ clash: "/2/x" });
    expect(merge(base, [{ id: 0 }, ...base], set("/2/x", 1))).toMatchObject([
      {},
      {},
      {},
      { id: 2, x: 1 },
      {},
    ]);
  });

  it("does not add an entry with an ID that somebody else has used meanwhile", () => {
    const base = { next: 2, items: [{ id: 1 }] };
    const theirs: JsonValue = { next: 3, items: [{ id: 1 }, { id: 2, text: "theirs" }] };
    expect(merge(base, theirs, set("/items/-", { id: 2, text: "mine" }))).toEqual({
      clash: "/items/-",
    });
    expect(merge(base, theirs, set("/items/0", { id: 2 }))).toEqual({ clash: "/items/0" });
    expect(merge(base, theirs, set("/next", 3))).toEqual({ clash: "/next" });
  });

  it("refuses to remove or replace what somebody else has changed inside", () => {
    const base = { cards: [{ id: "a", text: "A" }], view: { zoom: 1, x: 0 } };
    const theirs = { cards: [{ id: "a", text: "Theirs" }], view: { zoom: 2, x: 0 } };
    expect(merge(base, theirs, remove("/cards/0"))).toEqual({ clash: "/cards/0" });
    expect(merge(base, theirs, set("/view", { zoom: 1, x: 5 }))).toEqual({ clash: "/view" });
    expect(merge(base, theirs, set("", null))).toEqual({ clash: "" });
    expect(merge(base, theirs, set("/view/x", 5))).toMatchObject({ view: { zoom: 2, x: 5 } });
    // The other way round: they removed what these edits change.
    expect(merge(base, { cards: [] }, set("/cards/0/text", "x"))).toMatchObject({
      clash: "/cards/0/text",
    });
    expect(merge(base, { cards: [] }, set("/view/x", 5))).toEqual({ clash: "/view/x" });
  });

  it("does not take another thing under the same key for the one it was", () => {
    const base = { selected: { id: 1, done: false } };
    expect(merge(base, { selected: { id: 2, done: false } }, set("/selected/done", true))).toEqual({
      clash: "/selected/done",
    });
    expect(merge(base, { selected: [false] }, set("/selected/done", true))).toEqual({
      clash: "/selected/done",
    });
  });

  it("gives an edit that is wrong by itself its own reason and changes nothing", () => {
    const base = { rows: [1] };
    const current = { rows: [2, 1] };
    expect(() => merge(base, current, remove("/rows/4"))).toThrow("Invalid array index");
    expect(() => merge(base, current, set("/no/where", 1))).toThrow("Missing JSON pointer parent");
    expect(() => merge(base, current, remove("/rows/-"))).toThrow("Invalid array index");
    expect(() => merge(base, current, set("rows", 1))).toThrow("Invalid JSON pointer");
    expect(current).toEqual({ rows: [2, 1] });
  });

  it("does not let a later edit change an earlier one", () => {
    const edits = [set("/a", { n: 1 }), set("/a/n", 2)];
    expect(editArtifactState({}, edits).value).toEqual({ a: { n: 2 } });
    expect(edits[0]).toEqual(set("/a", { n: 1 }));
  });

  it("puts every change on its own entry, whatever happened to the list", () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * below);
    };
    type Card = { id: number; text: number; done: number };
    let accepted = 0;
    for (let round = 0; round < 2_000; round += 1) {
      const base: Card[] = Array.from({ length: 1 + random(5) }, (_, id) => ({
        id,
        text: 0,
        done: 0,
      }));
      const theirs: Card[] = base.map((card) => ({ ...card }));
      for (let step = random(5); step > 0; step -= 1) {
        const at = random(theirs.length);
        const kind = random(4);
        if (kind === 0) theirs.splice(at, 0, { id: 100 + step, text: 0, done: 0 });
        else if (kind === 1) theirs.splice(at, 1);
        else if (kind === 2) theirs.push(...theirs.splice(at, 1));
        else if (theirs[at]) theirs[at].text = 1;
      }
      const mine = base.map((card) => ({ ...card }));
      const wanted = theirs.map((card) => ({ ...card }));
      let clash = false;
      const edits: ArtifactStateEdit[] = [];
      for (let step = 1 + random(3); step > 0 && mine.length; step -= 1) {
        const at = random(mine.length);
        const { id } = mine[at]!;
        const target = wanted.findIndex((card) => card.id === id);
        const field = random(2) ? "text" : "done";
        if (random(3) === 0) {
          edits.push(remove(`/${at}`));
          clash ||= target < 0 || JSON.stringify(wanted[target]) !== JSON.stringify(mine[at]);
          mine.splice(at, 1);
          if (target >= 0) wanted.splice(target, 1);
        } else {
          edits.push(set(`/${at}/${field}`, 9));
          clash ||= target < 0 || wanted[target]![field] !== mine[at]![field];
          mine[at]![field] = 9;
          if (target >= 0) wanted[target]![field] = 9;
        }
      }
      const result = merge(base, theirs, ...edits);
      if (clash) expect(result).toHaveProperty("clash");
      else {
        accepted += 1;
        expect(result).toEqual(wanted);
      }
    }
    expect(accepted).toBeGreaterThan(500);
  });
});
