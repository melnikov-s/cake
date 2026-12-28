import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";
import * as digest from "../../../src/domain/cake-chats/cakeChatDigest";
import * as inbox from "../../../src/domain/conversations/completionInbox";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { familyStorageHarness } from "../helpers/familyStorageHarness";

const result = {
  coordinatorSessionId: "parent",
  sessionId: "child",
  title: "Research",
  summary: "Investigation complete",
  reportedAt: "2026-01-01",
  kind: "investigation" as const,
};

it.effect("retains each result and its notice once, also after its session is resolved", () =>
  Effect.gen(function* () {
    const storage = yield* SessionFamilyStorage;
    const queue = (id: string, sessionId = "child") =>
      inbox.queue({ ...result, id, sessionId, status: "completed" });
    yield* queue("first");
    yield* queue("second");
    yield* queue("other", "other-child");
    yield* queue("first");
    expect((yield* storage.state()).coordinatorDigest?.map((item) => item.id)).toEqual([
      "first",
      "second",
      "other",
    ]);
    yield* storage.closeResolvedCompletions(["child"]);
    yield* queue("first");
    // Its caller has not had them yet, so they stay queued.
    expect((yield* storage.state()).coordinatorDigest?.map((item) => item.id)).toEqual([
      "first",
      "second",
      "other",
    ]);
    yield* storage.removeDigest(["first", "second"]);
    yield* queue("first");
    const state = yield* storage.state();
    expect(state.completionInbox?.map((item) => [item.id, item.closed ?? false])).toEqual([
      ["first", true],
      ["second", true],
      ["other", false],
    ]);
    expect(state.coordinatorDigest?.map((item) => item.id)).toEqual(["other"]);
  }).pipe(Effect.provide(familyStorageHarness().layer)),
);

it.effect("loads results saved with decisions, and announces none of them again", () => {
  const path = "state/session-families.json";
  const saved = (id: string, state: string) => ({
    ...result,
    id,
    state,
    decisions: ["review", "resolve", "next-step"],
  });
  const decided = [
    saved("pending", "pending"),
    saved("deferred", "deferred"),
    saved("handled", "handled"),
    saved("dismissed", "dismissed"),
    saved("board:board-1:1", "pending"),
    saved("board:board-1:2", "deferred"),
  ];
  const { decisions: _, state: __, ...unread } = decided[0]!;
  const files = new Map([
    [
      path,
      JSON.stringify({
        version: 12,
        data: {
          families: [],
          turns: [],
          spawnedSessions: [],
          completionInbox: decided,
          coordinatorDigest: [{ ...unread, status: "completed" }],
        },
      }),
    ],
  ]);
  return Effect.gen(function* () {
    const storage = yield* SessionFamilyStorage;
    // A restart retries the delivery of every result it finds.
    for (const { decisions: _decisions, state: _state, ...item } of decided)
      yield* inbox.queue({ ...item, status: "completed" });
    const state = yield* storage.state();
    expect(state.completionInbox?.map((item) => [item.id, item.closed ?? false])).toEqual([
      ["pending", false],
      ["deferred", false],
      ["handled", true],
      ["dismissed", true],
      ["board:board-1:1", false],
      ["board:board-1:2", true],
    ]);
    const snapshot = { sessionId: "parent" } as never;
    const batch = yield* digest.prepareUserMessage(
      { snapshot: () => Effect.succeed(snapshot) },
      "Next question",
    );
    expect(batch.digestIds).toEqual(["pending"]);
    expect(batch.text).not.toMatch(/decisions/i);

    yield* storage.removeDigest(batch.digestIds);
    const written = JSON.parse(files.get(path)!);
    expect(written.version).toBe(14);
    expect(written.data.completionInbox).toHaveLength(decided.length);
    for (const item of written.data.completionInbox) {
      expect(item).not.toHaveProperty("state");
      expect(item).not.toHaveProperty("decisions");
    }
    const reopened = yield* Effect.gen(function* () {
      return yield* (yield* SessionFamilyStorage).state();
    }).pipe(Effect.provide(familyStorageHarness(files).layer));
    expect(reopened.completionInbox).toEqual(state.completionInbox);
    expect(reopened.coordinatorDigest).toEqual([]);
  }).pipe(Effect.provide(familyStorageHarness(files).layer));
});
