import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";
import type { FamilyTurn } from "../../../src/contracts/session-families/session-family-document";
import { rememberReceived } from "../../../src/domain/cake-chats/chatAgentMessages";
import { rememberUserMessage } from "../../../src/domain/cake-chats/chatMemory";
import * as filing from "../../../src/domain/cake-chats/chatMemoryFiling";
import * as todos from "../../../src/domain/projects/projectTodos";
import {
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
} from "../../../src/services/storage/ChatMemoryStorage";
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
import { electronAsNode } from "../helpers/permanentChatFixture";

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

const gone = "/project/.worktrees/removed";
const unavailable = "The interrupted session's Working Directory is unavailable.";

/** Leaves the inputs of these turns unfinished in a directory that no longer exists. */
const interrupt = (cake: Cake, sessionId: string, turns: readonly FamilyTurn[]) =>
  cake.run(
    Effect.gen(function* () {
      const recovery = yield* RuntimeRecoveryStorage;
      yield* recovery.update({
        sessionId,
        workingDirectory: gone,
        sessionDirectory: "/cake/sessions",
        profile: "ProjectSession",
        transcriptPersisted: true,
        state: "blocked",
        issue: `Error: ${unavailable} Restore it before continuing.`,
        inputs: turns.map(({ turnId }) => ({
          turnId,
          text: "Refactor the parser.",
          delivery: "prompt" as const,
          attachments: [],
          markdown: true,
        })),
      });
      for (const turn of turns) yield* cake.storage.recordTurn(turn);
    }),
  );
const saved = (cake: Cake, sessionId: string) =>
  cake.run(Effect.flatMap(RuntimeRecoveryStorage, (recovery) => recovery.get(sessionId)));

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

describe("a merge outcome that comes in a batch", () => {
  /** The user discusses `subject` while a batch brings that `merged` landed, with the result of
   * another session. `show` is what the chat's agent calls in that turn. */
  const batchWithMerge = Effect.fn("Test.batchWithMerge")(function* (
    cake: Cake,
    merged: string,
    subject: string,
  ) {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "cake-merge-outcome-"))),
      (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
    );
    const other = yield* cake.launch();
    // What a merge does: it resolves the session, closes its to-do and saves the outcome.
    yield* cake.storage.recordAutoMerge({
      id: "declaration",
      sessionId: merged,
      coordinatorSessionId: chatId,
      projectPath: project,
      workspacePath: "/tree",
      epoch: "epoch",
      commit: "a".repeat(40),
      runId: "run",
      state: "landing",
      readyToMerge: true,
    });
    yield* cake.resolve(merged);
    // This archive is a fake that lists no resolved sessions, so the to-do is closed here.
    const finished = yield* cake.todoOf(merged);
    if (finished) yield* cake.run(todos.completeResolved(project, [finished]));
    yield* cake.storage.updateAutoMerge("declaration", "landed", undefined, {
      targetBranch: "main",
      landedCommit: "b".repeat(40),
      merged: true,
      resolutionSucceeded: true,
      message: "Merged and resolved",
    });
    yield* cake.answer(other, last);
    yield* cake.pass(BATCH);
    const batch = cake.turnsOf(chatId).at(-1);
    expect(batch?.internal?._tag).toBe("UpdateBatch");
    expect(batch?.text).toContain("auto-merge:declaration");
    expect(batch?.text).toContain(last);

    const scope = { chatId };
    const memory = makeChatMemoryStorageLive(directory, { node: electronAsNode });
    return yield* cake.run(
      Effect.gen(function* () {
        yield* (yield* ChatMemoryStorage).startSource({
          ...scope,
          sessionId: "source",
          integration: "pi",
          startedAt: 1,
          reason: "first",
        });
        yield* rememberUserMessage(scope, {
          turnId: "question",
          createdAt: 10,
          text: "This ID is repeated",
          sourceSessionId: "source",
          subject: { _tag: "Todo", id: subject, chatId },
        });
        if (batch) yield* rememberReceived(scope, "source", { ...batch, turnId: "batch" }, 20);
        const show = (todoId: string) =>
          filing.showResult({ scope, executingTurnIds: () => Effect.succeed(["batch"]) }, todoId);
        return yield* Effect.all(
          { merged: show((yield* todos.ofSession(merged))?.id ?? ""), subject: show(subject) },
          { mode: "result" },
        );
      }).pipe(Effect.provide(memory)),
    );
  });

  it.effect("can be shown if its session worked for the to-do under discussion", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      const id = (yield* cake.todoOf(worker))?.id ?? "";
      const shown = yield* batchWithMerge(cake, worker, id);
      expect(yield* cake.todoOf(worker)).toMatchObject({ id, state: "done" });
      expect(shown.subject).toMatchObject({ _tag: "Success" });
    }),
  );

  it.effect("stays out of the chat if the user discusses another to-do", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      const { id } = yield* cake.run(
        todos.create(project, { title: "Slow startup", description: "" }),
      );
      const shown = yield* batchWithMerge(cake, worker, id);
      expect(shown).toMatchObject({
        merged: {
          _tag: "Failure",
          failure: { message: expect.stringContaining("not discussing") },
        },
        subject: {
          _tag: "Failure",
          failure: { message: expect.stringContaining("Nothing this turn received") },
        },
      });
    }),
  );
});

describe("a session that finished with a request still open", () => {
  // A message from the user continued it, so its answer settled that message's turn only.
  it.effect.each(["still open", "reported by the build that raised the alarm"])(
    "is not continued or reported after it was resolved (%s)",
    (state) =>
      Effect.gen(function* () {
        const disk = makeDisk();
        const worker = yield* cakeRun(disk, (cake) =>
          Effect.gen(function* () {
            const sessionId = yield* cake.handled();
            yield* cake.resolve(sessionId);
            yield* cake.pass(5);
            const turns = [
              request(sessionId, chatId, { resultDelivery: "notification" }),
              request(sessionId, chatId, { resultDelivery: "notification" }),
            ].map((turn) =>
              state === "still open"
                ? turn
                : {
                    ...turn,
                    outcome: "failed" as const,
                    report: { outcome: "failed" as const, text: unavailable },
                    deliveryError: "Expected a value with a length of at most 500",
                    deliveryFailureCount: 2,
                  },
            );
            yield* interrupt(cake, sessionId, turns);
            if (state !== "still open")
              for (const { turnId } of turns)
                yield* cake.storage.recordCompletion({
                  id: turnId,
                  coordinatorSessionId: chatId,
                  sessionId,
                  title: "Refactor the parser",
                  summary: unavailable,
                  resultText: unavailable,
                  kind: "blocked",
                  reportedAt: "2026-01-01T00:00:00.000Z",
                });
            const todo = yield* cake.todoOf(sessionId);
            if (todo) yield* cake.run(todos.completeResolved(project, [todo]));
            expect((yield* cake.todoOf(sessionId))?.state).toBe("done");
            return sessionId;
          }),
        );
        for (let restart = 0; restart < 2; restart++)
          yield* cakeRun(disk, (cake) =>
            Effect.gen(function* () {
              expect((yield* cake.storage.state()).turns).toEqual([]);
              yield* cake.pass(BATCH);
              expect(cake.inputs).toEqual([]);
              const todo = yield* cake.todoOf(worker);
              expect(todo?.state).toBe("done");
              expect(todo?.needsAttention ?? false).toBe(false);
              expect(todo?.status ?? "").not.toContain("Undelivered");
              const record = yield* saved(cake, worker);
              expect(record).toMatchObject({ state: "stopped", inputs: [] });
              expect(record?.issue).toBeUndefined();
              expect(record?.withdrawnInputs).toHaveLength(2);
            }),
          );
      }),
  );

  it.effect("is not reported as failed if its requester already has the answer", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const worker = yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          const sessionId = yield* cake.handled();
          // The launch prompt, which the session has read.
          yield* interrupt(cake, sessionId, [
            request(sessionId, chatId, { requestMessageId: sessionId }),
          ]);
          return sessionId;
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(90);
          expect(cake.inputs).toEqual([]);
          expect((yield* cake.storage.state()).turns).toEqual([]);
          expect((yield* cake.todoOf(worker))?.needsAttention ?? false).toBe(false);
          const record = yield* saved(cake, worker);
          expect(record).toMatchObject({ state: "complete", inputs: [] });
          expect(record?.issue).toBeUndefined();
        }),
      );
    }),
  );
});

describe("an interrupted session whose directory is gone", () => {
  it.effect("is reported once for all its requests, and the report counts as delivered", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      // Longer than the summary of a launch may be.
      const words = `Halfway through the parser. ${"One more detail. ".repeat(60)}`.trim();
      const worker = yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          const sessionId = yield* cake.launch();
          yield* cake.answer(sessionId, words);
          yield* cake.pass(BATCH);
          yield* cake.answer(chatId, "Go on.");
          // Neither request was read, so the delivered answer is not theirs.
          yield* interrupt(cake, sessionId, [
            request(sessionId, chatId, { resultDelivery: "notification" }),
            request(sessionId, chatId, { resultDelivery: "notification" }),
          ]);
          return sessionId;
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(90);
          const state = yield* cake.storage.state();
          expect(state.turns).toEqual([]);
          expect(state.coordinatorDigest).toHaveLength(1);
          expect(state.coordinatorDigest?.[0]).toMatchObject({
            sessionId: worker,
            status: "failed",
          });
          yield* cake.pass(BATCH);
          expect(cake.turnsOf(chatId)).toHaveLength(1);
          const [message] = told(cake, unavailable);
          expect(JSON.stringify(message)).toContain("Halfway through the parser.");
          expect((yield* cake.todoOf(worker))?.attentionReason ?? "").not.toContain("Undelivered");
          yield* cake.answer(chatId, "Noted.");
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(90);
          expect(told(cake, unavailable)).toHaveLength(0);
        }),
      );
    }),
  );
});
