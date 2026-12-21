import { expect, it } from "vitest";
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

it("inherits cards through a fork point, including ones on pages not loaded, and links the newest", () => {
  const cards = indexCards([artifact("unloaded"), artifact("kept", 2), artifact("later", 3)]);
  const parts = [row("kept"), { kind: "text", id: "answer", entryId: "native-7" }, row("later")];
  const inherited = cardsThrough(cards, parts, "native-7");
  expect(inherited.map((card) => card.callId)).toEqual(["unloaded", "kept"]);
  expect(cardPointers(inherited).map((pointer) => pointer.revision)).toEqual([2]);
});
