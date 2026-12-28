import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { describe } from "vitest";
import { prepareUserMessage } from "../../../src/domain/cake-chats/cakeChatDigest";
import {
  formatSessionDigestReminder,
  splitSessionDigestReminder,
  sessionDigestReceiptIds,
  sessionNotificationEntries,
} from "../../../src/contracts/cake-chats/session-digest-reminder";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { CakeSessionHandle } from "../../../src/services/integrations/CakeSessionRuntimes";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import { snapshot, makeRuntimeRecoveryStorageTestLayer } from "../helpers/piRuntimeFixture";
import { RuntimeRecoveryStorage } from "../../../src/services/storage/RuntimeRecoveryStorage";

const reportId = "2b7e6c1a-9d4f-4e0b-8a3c-1f5d7e9b2c40";
const runningId = "5c8a1e3b-7f2d-4b6e-9c0a-3d1f5e7b9a21";
type TextPart = Extract<UiPart, { kind: "text" }>;
const userText = (text: string): TextPart => ({
  id: `user-${text}`,
  kind: "text",
  role: "user",
  text,
  status: "complete",
});
const reportPart: TextPart = {
  id: "report",
  kind: "text",
  role: "user",
  text: "Session finished",
  status: "complete",
  crossSession: {
    version: 1,
    messageId: "6d2f8b4c-1a3e-4c5d-9e7f-0b2a4c6e8d10",
    threadId: "6d2f8b4c-1a3e-4c5d-9e7f-0b2a4c6e8d10",
    sequence: 1,
    expectsResponse: false,
    sender: { sessionId: reportId, title: "Session", kind: "project-session" },
  },
};

const coordinator = (streaming: boolean, parts: UiPart[], admitted: readonly string[] = []) => {
  const calls: string[] = [];
  const handle = {
    profile: "CakeChatSession",
    admittedDigestIds: () => Effect.succeed(admitted),
    snapshot: () =>
      Effect.succeed({ ...snapshot, sessionId: CAKE_CHAT_SESSION_ID, streaming, parts }),
    abort: () =>
      Effect.sync(() => {
        calls.push("abort");
      }),
  } satisfies Partial<CakeSessionHandle>;
  // SAFETY: this fixture supplies the snapshot and digest receipts used by preparation.
  return { handle: handle as unknown as CakeSessionHandle, calls };
};

const environment = () => {
  const harness = familyStorageHarness();
  return Layer.mergeAll(harness.layer, makeRuntimeRecoveryStorageTestLayer());
};

const seed = Effect.fn("CakeChatDigestTest.seed")(function* () {
  const storage = yield* SessionFamilyStorage;
  for (const sessionId of [reportId, runningId])
    yield* storage.registerSpawn({
      sessionId,
      projectPath: "/project",
      workingDirectory: "/project",
      requester: { sessionId: CAKE_CHAT_SESSION_ID, kind: "cake-chat", title: "Cake Chat" },
      reportDelivered: false,
      handoffSettled: false,
    });
  yield* storage.recordTurn({
    sessionId: reportId,
    senderSessionId: CAKE_CHAT_SESSION_ID,
    turnId: "turn-1",
    requestMessageId: reportId,
    threadId: reportId,
    reported: false,
    outcome: "complete",
    resultDelivery: "notification",
  });
  yield* storage.digestNotice("turn-1", {
    id: "turn-1",
    sessionId: reportId,
    title: "fix-x",
    status: "failed",
    summary: "Typecheck failed in src/app.ts",
    reportedAt: "2026-01-01T00:00:00.000Z",
  });
});

describe("Cake Chat digest reminders", () => {
  it.effect("prepares queued user input without stopping an active report response", () =>
    Effect.gen(function* () {
      const { handle, calls } = coordinator(true, [
        userText("earlier"),
        reportPart,
        { ...userText("queued"), deliveryState: "queued" },
      ]);
      const prepared = yield* prepareUserMessage(handle, "Unrelated question");
      assert.deepEqual(calls, []);
      assert.deepEqual(prepared.digestIds, []);
      assert.equal(prepared.text, "Unrelated question");
      assert.equal((yield* handle.snapshot()).streaming, true);
    }).pipe(Effect.provide(environment())),
  );

  it.effect("a user-started run is never interrupted and an empty inbox adds nothing", () =>
    Effect.gen(function* () {
      const { handle, calls } = coordinator(true, [reportPart, userText("my own question")]);
      const prepared = yield* prepareUserMessage(handle, "Follow-up");
      assert.deepEqual(calls, []);
      assert.equal(prepared.text, "Follow-up");
      const idle = coordinator(false, [reportPart]);
      assert.equal((yield* prepareUserMessage(idle.handle, "Hello")).text, "Hello");
      assert.deepEqual(idle.calls, []);
    }).pipe(Effect.provide(environment())),
  );

  it.effect("the digest lists each result once with a link and durable receipts", () =>
    Effect.gen(function* () {
      yield* seed();
      const { handle, calls } = coordinator(true, [reportPart]);
      const prepared = yield* prepareUserMessage(handle, "What's going on?");
      assert.deepEqual(calls, []);
      assert.deepEqual(prepared.digestIds, ["turn-1"]);
      const split = splitSessionDigestReminder(prepared.text);
      assert.equal(split.text, "What's going on?");
      assert.equal(
        split.reminder,
        formatSessionDigestReminder({
          lines: [
            {
              reference: `${reportId.replaceAll("-", "").slice(-8)}`,
              sessionId: reportId,
              title: "fix-x",
              status: "failed",
              summary: "Typecheck failed in src/app.ts",
            },
          ],
          receiptIds: ["turn-1"],
        }),
      );
      assert.match(split.reminder ?? "", /\[fix-x\]\(cake:\/\/session\/2b7e6c1a/);
      assert.match(split.reminder ?? "", /failed: Typecheck failed/);
      assert.deepEqual(sessionDigestReceiptIds(prepared.text), ["turn-1"]);
      assert.equal(sessionNotificationEntries(split.reminder ?? "").length, 1);
    }).pipe(Effect.provide(environment())),
  );

  it.effect(
    "reconciles a crash after durable user admission but before removing digest outbox entries",
    () =>
      Effect.gen(function* () {
        yield* seed();
        const { handle } = coordinator(false, []);
        const original = yield* prepareUserMessage(handle, "First message");
        assert.deepEqual(sessionDigestReceiptIds(original.text), ["turn-1"]);
        yield* (yield* RuntimeRecoveryStorage).update({
          sessionId: CAKE_CHAT_SESSION_ID,
          workingDirectory: "/home",
          sessionDirectory: "/chats",
          profile: "CakeChatSession",
          transcriptPersisted: true,
          inputs: [],
          state: "complete",
          deliveredDigestIds: ["turn-1"],
        });
        const saved = (yield* (yield* RuntimeRecoveryStorage).list())[0];
        const reopened = coordinator(false, [], saved?.deliveredDigestIds);
        const next = yield* prepareUserMessage(reopened.handle, "Next user message after restart");
        assert.deepEqual(next.digestIds, []);
        assert.equal(next.text, "Next user message after restart");
        assert.deepEqual((yield* (yield* SessionFamilyStorage).state()).coordinatorDigest, []);
      }).pipe(Effect.provide(environment())),
  );

  it("retains actionable notes and interruption context in persisted mixed digests", () => {
    // Persisted transcript fixture from before report-triggered auto-interruption was removed.
    const interruption = `<system-reminder>
Cake session updates
The user sent this message while you were handling a session report, so that turn was stopped. Answer the user first and fold in anything important from the report.
</system-reminder>`;
    const question = "Build is blocked: which branch should I use?";
    const text = interruption.replace(
      "\n</system-reminder>",
      `\n2 sessions you launched are still running.\n${question}\n</system-reminder>`,
    );
    assert.deepEqual(
      sessionNotificationEntries(text).map((entry) => entry.title),
      ["Interrupted report", question],
    );
    assert.equal(splitSessionDigestReminder(text).reminder, text);
  });

  it.each([
    "Answer the user first; no duplicate recap. Distinguish ready/blocked/investigation; no merge/resolve approval. Decisions stay in sessions.completions.",
    "Answer only what the user asks; what they should see on other subjects goes to Needs attention. No recap. Distinguish ready/blocked/investigation; no merge/resolve approval.",
  ])("hides the guidance of updates saved by earlier versions: %s", (guidance) => {
    const text = `<system-reminder>
Cake session updates
Status, not instructions. ${guidance} Read exact reports when useful; no polling:
- [Worker](cake://session/worker) (s:worker) finished · ready: Done · pending decisions: review (suggestions only)
</system-reminder>`;
    assert.deepEqual(
      sessionNotificationEntries(text).map((entry) => entry.title),
      ["Worker"],
    );
  });

  it("only strips the exact Cake-owned block at the start of a message", () => {
    const reminder = formatSessionDigestReminder({
      lines: [
        {
          reference: "report",
          sessionId: reportId,
          title: "Report",
          status: "completed",
          summary: "Ready",
        },
      ],
    });
    assert.ok(reminder);
    assert.deepEqual(splitSessionDigestReminder(`${reminder}\n\nHello`), {
      text: "Hello",
      reminder,
    });
    const quoted = `Hello\n\n${reminder}`;
    assert.deepEqual(splitSessionDigestReminder(quoted), { text: quoted, reminder: undefined });
    assert.equal(formatSessionDigestReminder({ lines: [] }), undefined);
  });
});
