import { it } from "@effect/vitest";
import { Context, Effect, FiberMap, Layer, Schedule, SubscriptionRef } from "effect";
import { describe, expect, vi } from "vitest";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import { encodeCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import type { ScheduledMessage } from "../../../src/contracts/scheduled-messages/scheduled-message-data";
import { defaultProjectSettings } from "../../../src/contracts/application/application-data";
import { shortId } from "../../../src/contracts/project-sessions/session-reference";
import * as todos from "../../../src/domain/projects/projectTodos";
import * as mergeQueue from "../../../src/domain/worktrees/mergeQueue";
import { assignRepair } from "../../../src/domain/worktrees/mergeQueueDecisions";
import { ScheduledMessages } from "../../../src/services/scheduled-messages/ScheduledMessages";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { MergeQueueStorage } from "../../../src/services/storage/MergeQueueStorage";
import { WorktreeLandingAgent } from "../../../src/services/worktrees/WorktreeLandingAgent";
import { WorktreeLandingCompletion } from "../../../src/services/worktrees/WorktreeLandingCompletion";
import { WorktreeLandingCoordinator } from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { emptyMergeQueueStorage } from "../../helpers/fakes/mergeQueueStorage";
import { DOCUMENT_VERSION } from "../../../src/services/storage/sessionFamilyDocumentCodec";

import {
  cakeRun,
  chatId,
  first,
  last,
  makeDisk,
  project,
  start,
} from "../helpers/delegatedWorkHarness";

/** Long enough for the grace period and a full batch window. */
const WAKE = 400;

describe("delegated sessions without a next step", () => {
  it.effect("after a lost report, wakes the owner once and then asks the user", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      // The result came in a later turn that Cake tied to nobody.
      cake.say(worker, "assistant", last);
      yield* cake.pass(WAKE);

      expect(cake.wakes()).toHaveLength(1);
      const [wake] = cake.wakes();
      expect(wake?.text).toContain(last);
      expect(wake?.text).not.toContain(first);
      expect(wake?.text).toContain(messageReference(worker, "assistant-2"));
      // A quiet background turn: nothing in it is a message of the user.
      expect(wake?.internal?._tag).toBe("UpdateBatch");
      expect(wake?.internal).toMatchObject({ sessionReports: [{ text: last }] });

      // The owner still works on it, so it can still give the session a next step.
      yield* cake.pass(WAKE);
      expect((yield* cake.todoOf(worker))?.needsAttention).not.toBe(true);
      yield* cake.answer(chatId, "Noted.");
      yield* cake.pass(WAKE);
      expect(yield* cake.todoOf(worker)).toMatchObject({
        state: "open",
        needsAttention: true,
        attentionReason: expect.stringContaining("Decide what happens with “Refactor the parser”"),
      });

      // The user's dismissal is final for this stall.
      yield* cake.setTodo(worker, { needsAttention: false });
      yield* cake.pass(WAKE * 2);
      expect((yield* cake.todoOf(worker))?.needsAttention).toBe(false);
      expect(cake.wakes()).toHaveLength(1);
      // Nobody woke the worker, and nothing landed or was resolved.
      expect(cake.turnsOf(worker)).toHaveLength(1);
      expect((yield* cake.storage.state()).autoMergeRequests ?? []).toEqual([]);

      // The user goes on with the worker, which owes the owner nothing for that.
      const answer = "I also fixed the flaky timer test in 9a01c77.";
      yield* cake.ask(worker, "Fix the flaky timer test too.");
      yield* cake.answer(worker, answer);
      yield* cake.pass(WAKE);
      expect(cake.wakes()).toHaveLength(2);
      expect(cake.wakes()[1]?.text).toContain(answer);
    }),
  );

  it.effect("after a crash, wakes the owner once with what the worker said last", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const partial = "The parser is split in two files. Next I run its checks.";
      const worker = yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          const sessionId = yield* cake.launch();
          cake.say(sessionId, "assistant", partial);
          return sessionId;
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(WAKE);
          // The report of the interrupted turn comes first, and the owner leaves it at that.
          expect(cake.turnsOf(chatId)).toHaveLength(1);
          expect(cake.wakes()).toHaveLength(0);
          yield* cake.answer(chatId, "It was interrupted.");
          yield* cake.pass(WAKE);
          expect(cake.wakes()).toHaveLength(1);
          expect(cake.wakes()[0]?.text).toContain(partial);
          yield* cake.answer(chatId, "Noted.");
          yield* cake.pass(WAKE);
          expect((yield* cake.todoOf(worker))?.needsAttention).toBe(true);
          expect(cake.wakes()).toHaveLength(1);
        }),
      );
    }),
  );

  const working = "The parser is split in two files. Next I run its checks.";
  const usageLimit = (minutes: number) =>
    `You have hit your ChatGPT usage limit (plus plan). Try again in ~${minutes} min.`;
  /** Its turn fails in the middle of the work, and the owner leaves the report at that. */
  const failed = Effect.fn("failed")(function* (
    cake: Effect.Success<ReturnType<typeof start>>,
    error: string,
    settings?: Parameters<typeof cake.launch>[0],
  ) {
    const worker = yield* cake.launch(settings);
    cake.say(worker, "assistant", working);
    yield* cake.pass(3);
    yield* cake.fail(worker, error);
    yield* cake.pass(310);
    yield* cake.answer(chatId, "I leave it.");
    yield* cake.pass(WAKE);
    return worker;
  });

  it.effect("names a usage limit that is still reached, and how to continue after its reset", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* failed(cake, usageLimit(42));
      expect(cake.wakes()).toHaveLength(1);
      const text = cake.wakes()[0]?.text ?? "";
      expect(text).toContain("the usage limit of its plan (ChatGPT) was reached");
      expect(text).not.toContain("no report, reply, landing or message is pending");
      expect(text).toContain(working);
      const [, resetsAt = ""] = /resets by (\S+Z)\./.exec(text) ?? [];
      // Refused some seconds after the start. Cake adds a minute, and half of one for the provider.
      expect(Date.parse(resetsAt)).toBeGreaterThan(43.5 * 60_000);
      expect(Date.parse(resetsAt)).toBeLessThan(44 * 60_000);
      expect(text).toContain(
        `sessions.schedule {sessionId: "${worker}", text: "Continue.", sendAt: "${resetsAt}"}`,
      );
      // Cake only tells. The owner decides.
      expect(cake.turnsOf(worker)).toHaveLength(1);
    }),
  );

  it.effect("says that a usage limit has reset, so that the owner continues the session now", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* failed(cake, usageLimit(1));
      expect(cake.wakes()).toHaveLength(1);
      const text = cake.wakes()[0]?.text ?? "";
      expect(text).toContain("the usage limit of its plan (ChatGPT) was reached");
      expect(text).toMatch(
        /available again since 1970-01-01T00:02:\S+Z\. Continue the session now/,
      );
      expect(text).not.toContain("sessions.schedule");
      expect(cake.turnsOf(worker)).toHaveLength(1);

      // It goes on, and later stops for no such reason.
      yield* cake.answer(chatId, "I continue it.");
      yield* cake.ask(worker, "Continue.");
      yield* cake.answer(worker, last);
      yield* cake.pass(WAKE);
      expect(cake.wakes()).toHaveLength(2);
      expect(cake.wakes()[1]?.text).toContain("no report, reply, landing or message is pending");
      expect(cake.wakes()[1]?.text).not.toContain("usage limit");
    }),
  );

  it.effect("lets Cake hold the message when nobody knows the reset of a usage limit", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.launch();
      cake.say(worker, "assistant", working);
      yield* cake.fail(worker, "You have hit your ChatGPT usage limit.");
      yield* cake.pass(310);
      // Another chat is refused too, so the plan is still used up.
      yield* cake.fail(chatId, "You have hit your ChatGPT usage limit.");
      yield* cake.pass(WAKE);
      expect(cake.wakes()).toHaveLength(1);
      expect(cake.wakes()[0]?.text).toContain("its reset time is unknown");
      expect(cake.wakes()[0]?.text).toContain(
        `{sessionId: "${worker}", text: "Continue.", delaySeconds: 60}`,
      );
    }),
  );

  it.effect("names the usage limit of a session whose landing the owner holds", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const reason = "Waiting for the full check of main";
      yield* failed(cake, usageLimit(42), { landingHold: { reason } });
      const told = cake.turnsOf(chatId).at(-1)?.text;
      expect(told).toContain("the usage limit of its plan (ChatGPT) was reached");
      expect(told).toContain(`You still hold its landing (${reason})`);
    }),
  );

  it.effect("blames no usage limit for a turn that another error ended", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      yield* failed(cake, "Connection lost");
      expect(cake.wakes()).toHaveLength(1);
      expect(cake.wakes()[0]?.text).toContain(
        "Idle with no next step: no report, reply, landing or message is pending. Give it one, resolve it, or put its to-do in Needs attention.",
      );
      expect(cake.wakes()[0]?.text).not.toContain("usage limit");
    }),
  );

  it.effect("does not repeat a wake after a restart, before or after its delivery", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const worker = yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          const sessionId = yield* cake.handled();
          yield* cake.pass(90);
          expect((yield* cake.storage.state()).coordinatorDigest).toHaveLength(1);
          expect(cake.wakes()).toHaveLength(0);
          return sessionId;
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(WAKE);
          expect(cake.wakes()).toHaveLength(1);
          yield* cake.answer(chatId, "Noted.");
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(WAKE);
          expect(cake.wakes()).toHaveLength(0);
          expect((yield* cake.todoOf(worker))?.needsAttention).toBe(true);
        }),
      );
    }),
  );

  it.effect("tells of several stalls in one turn, each once", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const workers = [yield* cake.launch(), yield* cake.launch()];
      for (const worker of workers) yield* cake.answer(worker, first);
      yield* cake.pass(310);
      yield* cake.answer(chatId, "I wait for both.");
      yield* cake.pass(WAKE);
      expect(cake.wakes()).toHaveLength(1);
      for (const worker of workers)
        expect(cake.wakes()[0]?.text).toContain(messageReference(worker, "assistant-1"));
    }),
  );

  it.effect("leaves the session alone once the owner gives it a next step", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.pass(WAKE);
      expect(cake.wakes()).toHaveLength(1);
      cake.background.add(worker);
      yield* cake.answer(chatId, "I started its checks again.");
      yield* cake.pass(WAKE);
      expect((yield* cake.todoOf(worker))?.needsAttention).not.toBe(true);
      expect(cake.wakes()).toHaveLength(1);
    }),
  );

  it.effect("withdraws a wake that was not delivered when the session goes on", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.pass(90);
      expect((yield* cake.storage.state()).coordinatorDigest).toHaveLength(1);
      cake.background.add(worker);
      yield* cake.setTodo(worker, { status: "Checks run again" });
      yield* cake.pass(WAKE);
      expect((yield* cake.storage.state()).coordinatorDigest).toEqual([]);
      expect(cake.wakes()).toHaveLength(0);
    }),
  );

  it.effect("asks the user when the wake cannot reach a stopped chat", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.stopChat;
      yield* cake.pass(WAKE * 2);
      expect((yield* cake.todoOf(worker))?.needsAttention).not.toBe(true);
      yield* cake.pass(WAKE);
      expect((yield* cake.todoOf(worker))?.needsAttention).toBe(true);
      expect(cake.wakes()).toHaveLength(0);
    }),
  );

  it.effect("asks the user, without a wake, when the session cannot be read", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      cake.settings.unreadable = true;
      yield* cake.pass(WAKE);
      expect(yield* cake.todoOf(worker)).toMatchObject({
        needsAttention: true,
        attentionReason: expect.stringContaining("Cake could not read it"),
      });
      const reads = cake.reads();
      yield* cake.pass(WAKE);
      expect(cake.reads()).toBe(reads);
      expect(cake.wakes()).toHaveLength(0);
    }),
  );

  it.effect("reads the messages of an idle session once, not on every event", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.pass(WAKE);
      yield* cake.answer(chatId, "Noted.");
      yield* cake.pass(WAKE);
      yield* cake.setTodo(worker, { needsAttention: false });
      yield* cake.pass(WAKE);
      const reads = cake.reads();
      const other = yield* cake.run(todos.create(project, { title: "Other", description: "" }));
      for (let revision = other.revision; revision < other.revision + 5; revision++) {
        yield* cake.run(
          todos.update(project, {
            id: other.id,
            expectedRevision: revision,
            status: `Step ${revision}`,
          }),
        );
        yield* cake.pass(90);
      }
      expect(cake.reads()).toBe(reads);
    }),
  );

  type Cake = Effect.Success<ReturnType<typeof start>>;
  const schedule = (
    cake: Cake,
    message: Pick<ScheduledMessage, "targetSessionId" | "text" | "trigger">,
  ) =>
    cake.run(
      Effect.flatMap(ScheduledMessages, (scheduled) =>
        scheduled.transact((messages) =>
          Effect.succeed([
            ...messages,
            {
              ...message,
              id: crypto.randomUUID(),
              createdAt: "1970-01-01T00:00:00.000Z",
              ...(message.trigger ? null : { sendAt: "1970-01-02T00:00:00.000Z" }),
            },
          ]),
        ),
      ),
    );
  const nextSteps = {
    "a command runs in the background": (cake, worker) =>
      Effect.sync(() => cake.background.add(worker)),
    "a turn runs": (cake, worker) => Effect.sync(() => cake.running.set(worker, () => undefined)),
    "it asked the user a question": (cake, worker) => Effect.sync(() => cake.questions.add(worker)),
    "Cake will land its declared work": (cake, worker) =>
      cake.run(
        Effect.gen(function* () {
          const landing = yield* WorktreeLandingCoordinator;
          const state = yield* SubscriptionRef.updateAndGet(landing.state, (state) => ({
            ...state,
            autoMergeProjects: [
              { projectPath: project, enabled: true, epoch: "epoch", status: "enabled" },
            ],
          }));
          yield* cake.storage.recordAutoMerge({
            id: "declaration",
            sessionId: worker,
            projectPath: project,
            // Where the worker was started. Cake lands nothing from elsewhere.
            workspacePath: project,
            epoch: "epoch",
            commit: "a".repeat(40),
            runId: state.autoMergeRunId ?? "",
            state: "ready",
            readyToMerge: true,
            message: "Waiting for the session to become idle",
          });
        }),
      ),
    "a landing is in progress": (cake, worker) =>
      cake.run(
        Effect.gen(function* () {
          const landing = yield* WorktreeLandingCoordinator;
          yield* SubscriptionRef.update(landing.state, (state) => ({
            ...state,
            operations: new Map([
              [
                "/tree",
                {
                  operationId: "landing",
                  workspacePath: "/tree",
                  sessionId: worker,
                  kind: "landing" as const,
                  phase: "rebasing" as const,
                  allowDirtyTarget: false,
                },
              ],
            ]),
          }));
        }),
      ),
    "a reply is owed": (cake, worker) =>
      cake.storage.recordTurn({
        sessionId: worker,
        senderSessionId: chatId,
        turnId: "follow-up",
        requestMessageId: "follow-up",
        threadId: "follow-up",
        reported: false,
        resultDelivery: "reply",
      }),
    "a message to it is scheduled": (cake, worker) =>
      schedule(cake, { targetSessionId: worker, text: "Continue." }),
    "a message to the owner about it is scheduled": (cake, worker) =>
      schedule(cake, { targetSessionId: chatId, text: `Check session ${shortId(worker)}.` }),
    "a scheduled message waits for it": (cake, worker) =>
      schedule(cake, {
        targetSessionId: chatId,
        text: "Review the result.",
        trigger: {
          condition: { _tag: "SessionFinished", session: { sessionId: worker, title: "Worker" } },
          state: {},
        },
      }),
    "its to-do is snoozed": (cake, worker) =>
      cake.setTodo(worker, { snoozedUntil: "1970-01-02T00:00:00.000Z" }),
    "its to-do is in Needs attention": (cake, worker) =>
      cake.setTodo(worker, { needsAttention: true, attentionReason: "Choose the format." }),
    "its to-do is done": (cake, worker) => cake.setTodo(worker, { state: "done" }),
    "it was resolved": (cake, worker) => cake.resolve(worker),
  } satisfies Record<string, (cake: Cake, worker: string) => unknown>;
  it.effect.each(Object.entries(nextSteps))("wakes nobody when %s", ([, nextStep]) =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* nextStep(cake, worker);
      const before = yield* cake.todoOf(worker);
      yield* cake.pass(WAKE * 3);
      expect(cake.turnsOf(chatId)).toHaveLength(1);
      expect(yield* cake.todoOf(worker)).toEqual(before);
    }),
  );

  it.effect("keeps a landing hold quiet while Project Chat has work, and then recalls it", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const reason = "Waiting for the full check of main";
      const holds = () => cake.turnsOf(chatId).filter(({ text }) => text.includes(reason));
      const worker = yield* cake.launch({ landingHold: { reason } });
      const check = yield* cake.launch();
      yield* cake.answer(worker, first);
      yield* cake.pass(310);
      yield* cake.answer(chatId, "I wait for the check.");

      // The check of main belongs to another to-do. Its result will bring Project Chat back.
      yield* cake.pass(WAKE);
      expect(cake.turnsOf(chatId)).toHaveLength(1);
      expect((yield* cake.todoOf(worker))?.needsAttention).not.toBe(true);

      yield* cake.answer(check, "Main is green.");
      yield* cake.pass(310);
      yield* cake.answer(chatId, "Good.");
      expect(holds()).toHaveLength(0);
      yield* cake.pass(WAKE);
      expect(holds()).toHaveLength(1);
      expect(holds()[0]?.text).toContain("sessions.set-landing-hold");
      yield* cake.answer(chatId, "Noted.");
      yield* cake.pass(WAKE);
      expect(yield* cake.todoOf(worker)).toMatchObject({
        needsAttention: true,
        attentionReason: expect.stringContaining(`Project Chat still holds its merge (${reason})`),
      });
      expect(holds()).toHaveLength(1);
    }),
  );

  const checkouts = fakeManagedWorktrees({
    records: () =>
      Effect.succeed([
        {
          projectPath: project,
          worktreePath: project,
          branch: "work",
          baseBranch: "main",
          createdAt: "1970-01-01T00:00:00.000Z",
        },
      ]),
  });
  /** Declares the work of an idle session and runs the real merge queue, whose batch ended so. */
  const queueWork = Effect.fn("queueWork")(function* (
    cake: Cake,
    worker: string,
    { batch, by }: { batch: "stopped" | "running"; by?: "user" },
  ) {
    const queue = Context.get(yield* Layer.build(emptyMergeQueueStorage()), MergeQueueStorage);
    yield* cake.run(
      Effect.gen(function* () {
        const landing = yield* WorktreeLandingCoordinator;
        yield* (yield* ApplicationState).transact((state) =>
          Effect.succeed({
            ...state,
            projects: state.projects.map((item) => ({
              ...item,
              autoMergeEnabled: true,
              settings: { ...defaultProjectSettings(), mergeCheckCommand: "check" },
            })),
          }),
        );
        yield* cake.storage.recordAutoMerge({
          id: "declaration",
          sessionId: worker,
          projectPath: project,
          workspacePath: project,
          epoch: "epoch",
          commit: "a".repeat(40),
          runId: "run",
          state: "ready",
          readyToMerge: true,
          queuedAt: 0,
        });
        const requestIds = new Set(["declaration"]);
        yield* SubscriptionRef.update(landing.state, (state) => ({
          ...state,
          autoMergeProjects: [{ projectPath: project, enabled: true, epoch: "epoch", status: "" }],
          mergeBatches: new Map([
            [
              project,
              batch === "stopped"
                ? {
                    stopped: {
                      requestIds,
                      ...(by ? { by } : null),
                      problem: {
                        summary: "Check fails on main",
                        detail: "One test failed.",
                        cause: "batch" as const,
                      },
                    },
                  }
                : { running: { batchId: "batch", requestIds, activity: "checking" as const } },
            ],
          ]),
        }));
        if (batch === "running")
          yield* FiberMap.run(landing.fibers, `merge-queue:${project}`, Effect.never);
      }),
    );
    yield* cake
      .run(
        mergeQueue.runPass().pipe(
          // test-time: virtual — TestClock drives the repeated worker pass.
          Effect.repeat(Schedule.spaced("1 second")),
          Effect.provide([
            checkouts,
            Layer.mock(WorktreeLandingAgent, {}),
            Layer.mock(WorktreeLandingCompletion, {}),
            Layer.succeed(MergeQueueStorage, queue),
          ]),
        ),
      )
      .pipe(Effect.forkScoped);
    return {
      /** As Project Chat does it with worktrees.assignQueueRepair. */
      assignRepair: (repairing: string) =>
        cake.run(
          assignRepair(
            { by: "project-chat", projectPath: project, sessionId: chatId },
            repairing,
          ).pipe(Effect.provide([checkouts, Layer.succeed(MergeQueueStorage, queue)])),
        ),
    };
  });
  const stops = (cake: Cake) =>
    cake.turnsOf(chatId).filter(({ text }) => text.includes("Check fails on main"));

  it.effect("wakes the owner once when the merge queue stops, and then asks the user", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* queueWork(cake, worker, { batch: "stopped" });
      yield* cake.pass(WAKE);
      expect(stops(cake)).toHaveLength(1);
      expect(stops(cake)[0]?.internal?._tag).toBe("UpdateBatch");
      expect(stops(cake)[0]?.text).toContain("One test failed.");
      expect(stops(cake)[0]?.text).toContain(worker);
      // The owner still works on it.
      yield* cake.pass(WAKE);
      expect((yield* cake.todoOf(worker))?.needsAttention).not.toBe(true);
      yield* cake.answer(chatId, "Noted.");
      yield* cake.pass(WAKE);
      expect(yield* cake.todoOf(worker)).toMatchObject({
        needsAttention: true,
        attentionReason: expect.stringContaining("merge queue stopped: Check fails on main"),
      });
      expect(cake.turnsOf(chatId)).toHaveLength(2);
      expect(cake.turnsOf(worker)).toHaveLength(1);
    }),
  );

  // Recurrence: the notice asked to link the repair to these to-dos, which todos.update refuses.
  it.effect("leaves the waiting work alone while a named session repairs the stopped queue", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      const queue = yield* queueWork(cake, worker, { batch: "stopped" });
      yield* cake.pass(WAKE);
      expect(stops(cake)[0]?.text).toContain("worktrees.assignQueueRepair");
      const repair = yield* cake.launch({ worktree: true });
      const before = yield* cake.todoOf(worker);
      expect((yield* cake.todoOf(repair))?.id).not.toBe(before?.id);
      yield* queue.assignRepair(repair);
      yield* cake.answer(chatId, "A session repairs it.");
      yield* cake.pass(WAKE * 2);
      expect(yield* cake.todoOf(worker)).toEqual(before);
      expect(cake.turnsOf(chatId)).toHaveLength(2);

      yield* cake.answer(repair, "I could not repair it.");
      // Project Chat hears of it before the user is asked.
      yield* cake.pass(310);
      expect(yield* cake.todoOf(worker)).toEqual(before);
      expect(cake.turnsOf(chatId)).toHaveLength(3);
      yield* cake.answer(chatId, "Noted.");
      yield* cake.pass(WAKE);
      expect(yield* cake.todoOf(worker)).toMatchObject({
        needsAttention: true,
        attentionReason: expect.stringContaining("merge queue stopped: Check fails on main"),
      });
    }),
  );

  it.effect("asks the user about a stopped merge queue when its owner cannot be woken", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.stopChat;
      yield* queueWork(cake, worker, { batch: "stopped" });
      yield* cake.pass(WAKE * 2);
      expect((yield* cake.todoOf(worker))?.needsAttention).not.toBe(true);
      yield* cake.pass(WAKE);
      expect((yield* cake.todoOf(worker))?.needsAttention).toBe(true);
      expect(stops(cake)).toHaveLength(0);
    }),
  );

  it.effect.each([
    { batch: "running" as const },
    { batch: "stopped" as const, by: "user" as const },
  ])("leaves work in a queue alone (batch $batch, stopped by: $by)", (state) =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      const before = yield* cake.todoOf(worker);
      yield* queueWork(cake, worker, state);
      yield* cake.pass(WAKE * 3);
      expect(cake.turnsOf(chatId)).toHaveLength(1);
      expect(yield* cake.todoOf(worker)).toEqual(before);
    }),
  );

  // Every report was once decoded again for every session ever delegated, which blocked Cake's main
  // process, and with it all input, for most of a second after each change.
  it.effect("decodes waiting reports as often for many delegated sessions as for one", () =>
    Effect.gen(function* () {
      const id = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      const reports = Array.from({ length: 5 }, (_, index) => ({
        id: `report-${index}`,
        recipientSessionId: chatId,
        text: encodeCrossSessionMessage("The checks passed.", {
          version: 1,
          messageId: id(index),
          threadId: id(index),
          sequence: 1,
          expectsResponse: false,
          resultDelivery: "ignore",
          sender: { sessionId: id(100 + index), title: "Worker", kind: "project-session" },
        }),
      }));
      const decodes = (sessions: number) =>
        Effect.scoped(
          Effect.gen(function* () {
            const disk = makeDisk();
            const sessionPurposes = Array.from({ length: sessions }, (_, index) => ({
              sessionId: id(1_000 + index),
              projectPath: project,
              purpose: "delegated",
              createdPurpose: "delegated",
              delegatedBySessionId: chatId,
            }));
            const data = {
              families: [],
              turns: [],
              spawnedSessions: [],
              sessionPurposes,
              deferredReferences: reports,
            };
            disk.files.set(
              "state/session-families.json",
              JSON.stringify({ version: DOCUMENT_VERSION, data }),
            );
            const cake = yield* start(disk);
            yield* cake.pass(3);
            const parse = vi.spyOn(JSON, "parse");
            yield* cake.storage.setBoardDeliveryPaused(id(0), true);
            yield* cake.pass(3);
            const count = parse.mock.calls.filter(([text]) =>
              text.startsWith('{"version":1,"messageId"'),
            ).length;
            parse.mockRestore();
            expect((yield* cake.storage.state()).sessionPurposes).toHaveLength(sessions);
            return count;
          }),
        );
      const one = yield* decodes(1);
      expect(one).toBeGreaterThanOrEqual(reports.length);
      expect(yield* decodes(50)).toBe(one);
    }),
  );

  it.effect("ignores User Sessions and what a Side Chat delegated", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const user = yield* cake.launch({ purpose: "user" });
      yield* cake.answer(user, last);
      const sideChat = cakeChatSideChatSessionId(1, chatId);
      const delegated = yield* cake.launch({ by: sideChat });
      yield* cake.answer(delegated, last);
      yield* cake.pass(WAKE * 3);
      expect(cake.wakes()).toHaveLength(0);
      const { completionInbox } = yield* cake.storage.state();
      expect(completionInbox?.filter(({ id }) => id.startsWith("stall:")) ?? []).toEqual([]);
    }),
  );

  it.effect("wakes global Cake Chat for its own session, and flags its to-do there", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.launch({ by: CAKE_CHAT_SESSION_ID });
      yield* cake.answer(worker, last);
      yield* cake.pass(310);
      yield* cake.answer(CAKE_CHAT_SESSION_ID, "Noted.");
      yield* cake.pass(WAKE);
      expect(cake.turnsOf(CAKE_CHAT_SESSION_ID)).toHaveLength(2);
      yield* cake.answer(CAKE_CHAT_SESSION_ID, "Noted.");
      yield* cake.pass(WAKE);
      expect(yield* cake.todoOf(worker)).toMatchObject({
        needsAttention: true,
        attentionReason: expect.stringContaining("Cake Chat did not continue it"),
      });
      expect(cake.turnsOf(chatId)).toHaveLength(0);
    }),
  );
});
