import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";
import { encodeCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import type { PendingReport } from "../../../src/contracts/conversations/pending-report";
import { emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import * as reports from "../../../src/domain/conversations/pendingReports";
import * as attention from "../../../src/domain/projects/projectTodoAttention";
import * as todos from "../../../src/domain/projects/projectTodos";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { DOCUMENT_VERSION } from "../../../src/services/storage/sessionFamilyDocumentCodec";
import { cakeRun, chatId, last, makeDisk, project, start } from "../helpers/delegatedWorkHarness";
import { heldAttentionHarness } from "../helpers/heldAttentionHarness";

/** Long enough for the grace period and a full batch window. */
const WAKE = 400;
const uuid = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

function report(index: number, sender: string, fields: Partial<PendingReport> = {}): PendingReport {
  return {
    id: uuid(index),
    recipientSessionId: chatId,
    text: encodeCrossSessionMessage(`Old report ${index}.`, {
      version: 1,
      messageId: uuid(index),
      threadId: uuid(index),
      sequence: 1,
      expectsResponse: false,
      resultDelivery: "ignore",
      sender: { sessionId: sender, title: "Worker", kind: "project-session" },
    }),
    ...fields,
  };
}

const waiting = (storage: SessionFamilyStorage["Service"]) =>
  storage
    .state()
    .pipe(Effect.map(({ deferredReferences }) => (deferredReferences ?? []).map(({ id }) => id)));

describe("reports held for a to-do that is done", () => {
  it.effect("of an older version leave without a delivery or an alert, and all others stay", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const senders = Array.from({ length: 40 }, (_, index) => uuid(100 + index));
      for (const sender of senders)
        disk.histories.set(sender, [
          { id: "assistant-0", role: "assistant", text: last, timestamp: 0 },
        ]);
      const item = {
        title: "Old work",
        description: "",
        status: "",
        revision: 1,
        associations: [],
      };
      const [open, snoozed, deleted] = [uuid(501), uuid(502), uuid(503)];
      disk.todos = {
        ...emptyProjectTodos(),
        items: [
          ...senders.map((sessionId, index) => ({
            ...item,
            id: uuid(200 + index),
            state: "done" as const,
            associations: [{ kind: "session" as const, sessionId, title: "Worker" }],
          })),
          { ...item, id: open, state: "open", needsAttention: true, attentionReason: "Decide." },
          {
            ...item,
            id: snoozed,
            state: "open",
            needsAttention: true,
            attentionReason: "Decide.",
            snoozedUntil: "1970-02-01T00:00:00.000Z",
          },
        ],
      };
      const kept = [
        report(301, "elsewhere-1", { attentionTodoId: open }),
        report(302, "elsewhere-2", { attentionTodoId: snoozed }),
        report(303, "elsewhere-3", { attentionTodoId: deleted }),
        // Delivered, but Project Chat has not told the user yet.
        report(304, senders[0]!, { admissions: 3 }),
        // Another conversation still has to receive it.
        report(305, "elsewhere-4", { recipientSessionId: "another-chat", admissions: 1 }),
      ];
      disk.files.set(
        "state/session-families.json",
        JSON.stringify({
          version: DOCUMENT_VERSION,
          data: {
            families: [],
            turns: [],
            spawnedSessions: [],
            sessionPurposes: senders.map((sessionId) => ({
              sessionId,
              projectPath: project,
              purpose: "delegated",
              createdPurpose: "delegated",
              delegatedBySessionId: chatId,
            })),
            deferredReferences: [
              ...senders.map((sender, index) =>
                report(index, sender, { attentionTodoId: uuid(200 + index) }),
              ),
              ...kept,
            ],
          },
        }),
      );
      for (const _start of ["first", "second"])
        yield* cakeRun(disk, (cake) =>
          Effect.gen(function* () {
            const before = yield* cake.run(todos.list(project));
            yield* cake.pass(WAKE * 3);
            expect(yield* waiting(cake.storage)).toEqual(kept.map(({ id }) => id));
            expect((yield* cake.storage.state()).handledReports).toHaveLength(senders.length);
            expect(cake.inputs).toEqual([]);
            expect((yield* cake.storage.state()).coordinatorDigest ?? []).toEqual([]);
            expect(yield* cake.run(todos.list(project))).toEqual(before);
          }),
        );
    }),
  );

  it.effect("leave when it closes, and its session counts as stalled once it is open again", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.launch();
      yield* cake.setTodo(worker, { needsAttention: true, attentionReason: "Choose the format." });
      yield* cake.answer(worker, last);
      yield* cake.pass(WAKE);
      expect(yield* waiting(cake.storage)).toHaveLength(1);

      yield* cake.setTodo(worker, { state: "done" });
      yield* cake.pass(WAKE);
      expect(yield* waiting(cake.storage)).toEqual([]);
      expect(cake.turnsOf(chatId)).toHaveLength(0);

      yield* cake.setTodo(worker, { state: "open" });
      yield* cake.pass(WAKE);
      expect(cake.wakes()).toHaveLength(1);
      expect(cake.turnsOf(chatId)).toHaveLength(1);
    }),
  );

  it.effect("stay for a dismissed to-do, but do not hide that its session stalled", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.launch();
      yield* cake.setTodo(worker, { needsAttention: true, attentionReason: "Choose the format." });
      yield* cake.answer(worker, last);
      yield* cake.pass(WAKE);
      expect(cake.wakes()).toHaveLength(0);

      yield* cake.setTodo(worker, { needsAttention: false });
      yield* cake.pass(WAKE);
      expect(yield* waiting(cake.storage)).toHaveLength(1);
      expect(cake.wakes()).toHaveLength(1);
    }),
  );

  const flagged = {
    title: "Review the parser",
    description: "",
    needsAttention: true,
    attentionReason: "Review it",
    associations: [{ kind: "session" as const, sessionId: "worker", title: "Worker" }],
  };

  it.effect("do not take along a report that arrives while they are cleared", () => {
    const { layer } = heldAttentionHarness();
    return Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      const item = yield* todos.create(project, flagged);
      expect(yield* attention.hold(report(1, "worker"), { sessionId: "worker" })).toBe(true);
      yield* todos.update(project, { id: item.id, expectedRevision: 0, state: "done" });

      // The to-do asks again, with a new result, after Cake saw that it was done.
      const arrivals = Effect.gen(function* () {
        yield* todos.update(project, {
          id: item.id,
          expectedRevision: 1,
          state: "open",
          needsAttention: true,
          attentionReason: "Review the second result",
        });
        yield* attention.hold(report(2, "worker"), { sessionId: "worker" });
        yield* storage.deferReferenceNotice(report(3, "other-worker"));
      });
      const context = yield* Effect.context<
        Effect.Services<typeof arrivals> | SessionFamilyStorage
      >();
      yield* attention.settleClosed().pipe(
        Effect.provideService(SessionFamilyStorage, {
          ...storage,
          closeAttentionReports: (recipient, ids) =>
            arrivals.pipe(
              Effect.provide(context),
              Effect.orDie,
              Effect.andThen(storage.closeAttentionReports(recipient, ids)),
            ),
        }),
      );
      expect(yield* waiting(storage)).toEqual([uuid(2), uuid(3)]);
      yield* attention.settleClosed();
      expect(yield* waiting(storage)).toEqual([uuid(2), uuid(3)]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "do not come back with a retry, and do not swallow the answer to another request",
    () => {
      const { layer } = heldAttentionHarness();
      return Effect.gen(function* () {
        const storage = yield* SessionFamilyStorage;
        const resultMessageRef = messageReference(uuid(900), "answer");
        const item = yield* todos.create(project, flagged);
        const held = report(1, "worker", { resultMessageRef, responseKey: "first-request" });
        yield* attention.hold(held, { sessionId: "worker" });
        yield* todos.update(project, { id: item.id, expectedRevision: 0, state: "done" });
        yield* attention.settleClosed();

        expect(yield* attention.hold(held, { sessionId: "worker" })).toBe(true);
        yield* storage.deferReferenceNotice({ ...held, id: uuid(2) });
        expect(yield* waiting(storage)).toEqual([]);

        const other = report(3, "worker", { resultMessageRef, responseKey: "second-request" });
        expect(yield* attention.hold(other, { sessionId: "worker" })).toBe(false);
        yield* storage.deferReferenceNotice(other);
        // Without an admission, so the next batch delivers it.
        expect((yield* storage.state()).deferredReferences).toEqual([other]);
        expect((yield* reports.list(chatId, {})).total).toBe(1);
      }).pipe(Effect.provide(layer));
    },
  );
});
