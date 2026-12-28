import { describe, expect, it } from "vitest";
import type { JsonValue } from "../../../../src/contracts/serialization/json-contract";
import {
  applyPatch,
  diffJson,
  sameJson,
} from "../../../../src/services/storage/internal/jsonPatch";

/** As storage uses it: the patch goes through a file. */
const roundTrip = (before: JsonValue, after: JsonValue) => {
  const patch = diffJson(before, after);
  const text = patch && JSON.stringify(patch);
  return { text, result: text ? applyPatch(before, JSON.parse(text)) : before };
};

/** Repeatable pseudo-random numbers, so that a failure can be run again. */
const random = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

const records = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `record-${index}`,
    state: "open",
    text: `Report ${index} `.repeat(40),
  }));

describe("JSON patches", () => {
  it("rebuild the changed value for thousands of random documents", () => {
    const next = random(28);
    const pick = (count: number) => Math.floor(next() * count);
    const value = (depth: number): JsonValue => {
      const kind = pick(depth > 0 ? 8 : 5);
      if (kind < 5) return [null, true, pick(5), `text-${pick(4)}`, ""][kind] ?? null;
      if (kind < 7) return Array.from({ length: pick(6) }, () => value(depth - 1));
      return Object.fromEntries(
        Array.from({ length: pick(5) }, () => [
          ["id", "path", "text", "__proto__", "0"][pick(5)],
          value(depth - 1),
        ]),
      );
    };
    const edit = (current: JsonValue, depth: number): JsonValue => {
      if (pick(5) === 0) return value(depth);
      if (Array.isArray(current)) {
        const items: JsonValue[] = current.map((item) => (pick(3) ? item : edit(item, depth - 1)));
        if (pick(2)) items.splice(pick(items.length + 1), pick(3));
        if (pick(2)) items.splice(pick(items.length + 1), 0, value(depth - 1));
        if (pick(4) === 0) items.reverse();
        return items;
      }
      if (typeof current === "object" && current !== null)
        return Object.fromEntries(
          Object.entries(current)
            .filter(() => pick(5) > 0)
            .map(([key, item]) => [key, pick(3) ? item : edit(item, depth - 1)]),
        );
      return current;
    };
    for (let index = 0; index < 5_000; index++) {
      const before = value(4);
      const after = edit(before, 4);
      const { result, text } = roundTrip(before, after);
      expect(result).toEqual(after);
      expect(text === undefined).toBe(sameJson(before, after));
    }
  });

  it("hold only what changed in a long list, wherever it changed", () => {
    const before = { list: records(1_000), other: "x".repeat(10_000) };
    const replaced = (index: number, change: object) =>
      before.list.map((item, position) => (position === index ? { ...item, ...change } : item));
    const added = { id: "new", state: "open", text: "New" };
    for (const list of [
      replaced(500, { state: "done" }),
      [...before.list, added],
      [added, ...before.list],
      before.list.filter((_, index) => index % 300 !== 7),
      // Removed at one end and changed at the other, in one update.
      replaced(990, { state: "done" }).slice(1),
      // Several places at once.
      [...replaced(400, { state: "done" }).filter(({ id }) => id !== "record-10"), added],
      // Moved to the end, as saving a session's details does.
      [...before.list.filter(({ id }) => id !== "record-3"), ...before.list.slice(3, 4)],
    ]) {
      const { result, text } = roundTrip(before, { ...before, list });
      expect(result).toEqual({ ...before, list });
      expect(text!.length).toBeLessThan(200);
    }
  });

  it("treat a member that JSON leaves out as absent", () => {
    // SAFETY: a Schema can encode an absent member as undefined, which JsonValue does not describe.
    const after = { a: 1, b: undefined } as unknown as JsonValue;
    expect(diffJson({ a: 1 }, after)).toBeUndefined();
    expect(roundTrip({ a: 1, b: 2 }, after).result).toEqual({ a: 1 });
  });

  it.each<JsonValue>([
    null,
    {},
    { o: [] },
    { a: [[0, 3]] },
    { a: [[-1, 1]] },
    { a: [{ i: 9, p: { v: 1 } }] },
    { a: ["x"] },
  ])("refuse to apply %j", (patch) => {
    expect(() => applyPatch([1, 2], patch)).toThrow("Malformed change record");
  });
});
