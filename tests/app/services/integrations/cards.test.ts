import { expect, it, vi } from "vitest";
import type { SessionCard } from "../../../../src/contracts/conversations/session-card";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import {
  cardPointers,
  cardsThrough,
  indexCards,
  withCards,
} from "../../../../src/services/integrations/cards";

const artifact = (callId: string, revision = 1): SessionCard => ({
  kind: "artifact",
  callId,
  pointer: {
    protocol: "cake.artifact/v1",
    lineageId: "chart",
    revision,
    kind: "html",
    digest: "a".repeat(64),
    stableRef: "cake://artifact/chart",
    exactRef: `cake://artifact/chart@r${revision}`,
  },
});
const row = (id: string, nested: string[] = []): UiPart => ({
  kind: "tool",
  id,
  name: "agent",
  input: "{}",
  state: "running",
  ...(nested.length
    ? {
        nestedCalls: {
          calls: nested.map((call) => ({
            id: call,
            name: "cake",
            input: "{}",
            state: "success" as const,
            outputAvailability: "live" as const,
          })),
        },
      }
    : null),
});

it("gives a card published inside a nested call its own row after the parent", () => {
  const parent = row("parent", ["plain", "published"]);
  expect(withCards(parent, indexCards([artifact("published")]), "session")).toEqual([
    parent,
    {
      kind: "tool",
      id: "published",
      name: "cake",
      input: "{}",
      state: "success",
      artifactId: "chart",
      artifactRevision: 1,
    },
  ]);
});

it("never puts a card on text or on another call", () => {
  const cards = indexCards([artifact("call")]);
  const text: UiPart = { kind: "text", id: "call", role: "user", text: "Hi", status: "complete" };
  expect(withCards(text, cards, "session")).toEqual([text]);
  expect(withCards(row("other"), cards, "session")).toEqual([row("other")]);
});

const answer = (id: string): UiPart => ({
  kind: "text",
  id: `part-${id}`,
  entryId: id,
  role: "assistant",
  text: id,
  status: "complete",
});
/** Three pages, newest first, as an integration with long histories returns them. */
const newest = { parts: [row("third"), answer("answer-3")], cursor: "2" };
const pages: Record<string, { parts: UiPart[]; cursor?: string }> = {
  "2": { parts: [row("second"), answer("answer-2")], cursor: "1" },
  "1": { parts: [row("first"), answer("answer-1")] },
};
const older = vi.fn(async (cursor: string) => pages[cursor]!);
const cards = indexCards([artifact("first"), artifact("second", 2), artifact("third", 3)]);
const inherited = async (...input: Parameters<typeof cardsThrough>) =>
  (await cardsThrough(...input)).map((card) => card.callId);

it("inherits only cards shown up to the forked message, however far back it is", async () => {
  older.mockClear();
  expect(await inherited(cards, "answer-3", newest, older)).toEqual(["first", "second", "third"]);
  expect(older).not.toHaveBeenCalled();
  expect(await inherited(cards, "answer-2", newest, older)).toEqual(["first", "second"]);
  expect(older.mock.calls).toEqual([["2"]]);
  expect(await inherited(cards, "answer-1", newest, older)).toEqual(["first"]);
});

it("inherits nothing when the forked message cannot be placed", async () => {
  expect(await inherited(cards, "answer-1", newest)).toEqual([]);
  expect(await inherited(cards, "unknown", newest, older)).toEqual([]);
  expect(await inherited(cards, "answer-1", undefined, older)).toEqual([]);
  // A cursor that leads back to itself must not hang the fork.
  expect(await inherited(cards, "answer-1", newest, async () => newest)).toEqual([]);
});

it("links the newest inherited revision of each artifact", () => {
  expect(
    cardPointers([artifact("first"), artifact("second", 2)]).map((pointer) => pointer.revision),
  ).toEqual([2]);
});
