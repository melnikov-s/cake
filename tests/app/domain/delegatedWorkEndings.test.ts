import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";
import type { FamilyTurn } from "../../../src/contracts/session-families/session-family-document";
import { RuntimeRecoveryStorage } from "../../../src/services/storage/RuntimeRecoveryStorage";
import {
  cakeRun,
  chatId,
  first,
  last,
  makeDisk,
  project,
  start,
} from "../helpers/delegatedWorkHarness";

type Cake = Effect.Success<ReturnType<typeof start>>;

/** Longer than a batch window. */
const BATCH = 310;
const unanswered = "The session was resolved before it answered this request.";

/** Every input of the owner that has this text. */
const told = (cake: Cake, text: string, owner = chatId) =>
  cake.turnsOf(owner).filter((input) => JSON.stringify(input).includes(text));

/** A request of one session to another, which nobody has answered yet. */
const request = (sessionId: string, senderSessionId: string, fields: Partial<FamilyTurn> = {}) => ({
  sessionId,
  senderSessionId,
  turnId: crypto.randomUUID(),
  requestMessageId: crypto.randomUUID(),
  threadId: crypto.randomUUID(),
  reported: false,
  resultDelivery: "reply" as const,
  ...fields,
});

describe("whoever delegated a task hears how it ended", () => {
  it.effect("gets the result once if a merge resolves the session before the batch is due", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.launch();
      yield* cake.answer(worker, first);
      expect(told(cake, first)).toHaveLength(0);
      yield* cake.resolve(worker);
      yield* cake.pass(BATCH);
      expect(told(cake, first)).toHaveLength(1);
      yield* cake.answer(chatId, "Noted.");
      yield* cake.pass(BATCH * 2);
      expect(cake.turnsOf(chatId)).toHaveLength(1);
      expect((yield* cake.storage.state()).coordinatorDigest ?? []).toEqual([]);
    }),
  );

  it.effect("gets the result once if Cake restarts between the merge and the delivery", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          const worker = yield* cake.launch();
          yield* cake.answer(worker, first);
          yield* cake.resolve(worker);
          expect(told(cake, first)).toHaveLength(0);
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(BATCH);
          expect(told(cake, first)).toHaveLength(1);
          yield* cake.answer(chatId, "Noted.");
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(BATCH);
          expect(cake.turnsOf(chatId)).toHaveLength(0);
        }),
      );
    }),
  );

  it.effect("gets several results of resolved sessions in one batch", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const workers = [yield* cake.launch(), yield* cake.launch()];
      yield* cake.answer(workers[0] ?? "", first);
      yield* cake.answer(workers[1] ?? "", last);
      for (const worker of workers) yield* cake.resolve(worker);
      yield* cake.pass(BATCH);
      expect(cake.turnsOf(chatId)).toHaveLength(1);
      expect(told(cake, first)).toHaveLength(1);
      expect(told(cake, last)).toHaveLength(1);
    }),
  );

  it.effect("hears of a request that Resolve withdrew, with the session's last message", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.storage.recordTurn(request(worker, chatId));
      yield* cake.resolve(worker);
      yield* cake.pass(5);
      expect(told(cake, unanswered)).toHaveLength(1);
      expect(told(cake, unanswered)[0]?.text).toContain(`Its last message: ${first}`);
      yield* cake.answer(chatId, "Noted.");
      yield* cake.pass(BATCH);
      expect(told(cake, unanswered)).toHaveLength(1);
    }),
  );

  it.effect("hears nothing of a request that it ended itself", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.storage.recordTurn(request(worker, chatId));
      yield* cake.resolve(worker, chatId);
      yield* cake.pass(BATCH);
      expect(cake.turnsOf(chatId)).toHaveLength(1);
      expect((yield* cake.storage.state()).turns).toEqual([]);
    }),
  );

  it.effect("hears of it after a restart that came between Resolve and its last step", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const worker = yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          const sessionId = yield* cake.handled();
          yield* cake.resolve(sessionId);
          // Cake stopped with the archive written and the fence still up.
          yield* cake.storage.recordTurn(request(sessionId, chatId));
          yield* cake.storage.fenceResolution([sessionId], true);
          return sessionId;
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(5);
          expect((yield* cake.storage.state()).pendingWithdrawals).not.toContain(worker);
          expect(told(cake, unanswered)).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect("gets what the session said last if the session cannot go on", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      const issue = "The saved transcript is missing.";
      yield* cake.storage.recordTurn(request(worker, chatId));
      yield* cake.run(
        Effect.gen(function* () {
          const recovery = yield* RuntimeRecoveryStorage;
          yield* recovery.update({
            sessionId: worker,
            workingDirectory: project,
            sessionDirectory: "/cake/sessions",
            profile: "ProjectSession",
            transcriptPersisted: true,
            inputs: [],
            ...(yield* recovery.get(worker)),
            state: "blocked",
            issue,
          });
        }),
      );
      // It gets a moment to come back.
      yield* cake.pass(30);
      expect(told(cake, issue)).toHaveLength(0);
      yield* cake.pass(60);
      expect(told(cake, issue)).toHaveLength(1);
      expect(told(cake, issue)[0]?.text).toContain(`Its last message: ${first}`);
      yield* cake.answer(chatId, "Noted.");
      yield* cake.pass(30);
      expect(told(cake, issue)).toHaveLength(1);
    }),
  );

  it.effect("hears nothing of a queue that the user paused", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      const waiting = request(worker, chatId);
      yield* cake.storage.recordTurn(waiting);
      yield* cake.run(
        Effect.gen(function* () {
          const recovery = yield* RuntimeRecoveryStorage;
          const saved = yield* recovery.get(worker);
          if (saved) yield* recovery.update({ ...saved, state: "stopped" });
          expect(saved).toBeDefined();
        }),
      );
      yield* cake.pass(BATCH);
      expect((yield* cake.storage.state()).turns).toEqual([waiting]);
    }),
  );

  it.effect("still gets the result, in full, if the session is deleted", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const report = `Summary.\n\n${"A detail of the report. ".repeat(20)}The end.`;
      const worker = yield* cake.launch();
      yield* cake.answer(worker, report);
      yield* cake.resolve(worker);
      yield* cake.remove(worker);
      yield* cake.pass(BATCH);
      const [message, ...others] = told(cake, "The end.");
      expect(others).toEqual([]);
      expect(message?.text).toContain("The end.");
      // Nothing is behind the link any more.
      expect(message?.text).not.toContain(`${worker}?message=`);
    }),
  );
});

describe("a result whose requester is resolved", () => {
  it.effect.each(["reply", "notification"] as const)(
    "is shown once on the to-do of the session that finished (%s)",
    (resultDelivery) =>
      Effect.gen(function* () {
        const cake = yield* start(makeDisk());
        const caller = yield* cake.handled();
        const worker = yield* cake.launch();
        yield* cake.answer(worker, first);
        yield* cake.pass(BATCH);
        yield* cake.answer(chatId, "Noted.");
        yield* cake.storage.recordTurn(
          request(worker, caller, {
            resultDelivery,
            outcome: "complete",
            report: {
              outcome: "result",
              text: last,
              resultMessageRef: `cake://session/${worker}?message=assistant-1`,
            },
          }),
        );
        yield* cake.resolve(caller);
        yield* cake.pass(BATCH);
        expect(cake.turnsOf(caller)).toHaveLength(1);
        const todo = yield* cake.todoOf(worker);
        expect(todo).toMatchObject({ state: "open", needsAttention: true });
        expect(todo?.attentionReason).toMatch(/^Undelivered: /);
        expect(todo?.associations).toContainEqual(
          expect.objectContaining({ ref: `cake://session/${worker}?message=assistant-1` }),
        );
        const state = yield* cake.storage.state();
        expect(state.turns).toEqual([]);
        expect(state.coordinatorDigest ?? []).toEqual([]);
        // The user has seen it.
        yield* cake.setTodo(worker, { needsAttention: false });
        yield* cake.pass(30);
        expect((yield* cake.todoOf(worker))?.needsAttention).toBe(false);
      }),
  );

  it.effect("has the result on the to-do if Cake cannot deliver it", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      cake.refused.add(chatId);
      yield* cake.storage.recordTurn(
        request(worker, chatId, {
          outcome: "complete",
          report: { outcome: "result", text: last },
        }),
      );
      yield* cake.pass(60);
      expect(told(cake, last)).toHaveLength(0);
      const todo = yield* cake.todoOf(worker);
      expect(todo).toMatchObject({ state: "open", needsAttention: true });
      expect(todo?.attentionReason).toMatch(/^Undelivered: /);
      // It can still be sent once the cause is fixed.
      expect((yield* cake.storage.state()).turns).toHaveLength(1);
    }),
  );
});
