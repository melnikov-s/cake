import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import { todoLink } from "../../../src/contracts/conversations/cake-link";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import {
  PendingReportAcknowledge,
  type PendingReport,
} from "../../../src/contracts/conversations/pending-report";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { subagentLink } from "../../../src/contracts/subagents/subagent-reference";
import { rememberReceived } from "../../../src/domain/cake-chats/chatAgentMessages";
import * as reports from "../../../src/domain/conversations/pendingReports";
import * as todos from "../../../src/domain/projects/projectTodos";
import type { CakeSessionHandle } from "../../../src/services/integrations/CakeSessionRuntimes";
import { ChatMemoryStorage } from "../../../src/services/storage/ChatMemoryStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import {
  answer,
  ask,
  chat,
  otherChat,
  otherProject,
  project,
  sideChat,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";
import { snapshot } from "../helpers/piRuntimeFixture";

const id = "20000000-0000-4000-8000-000000000001";
const later = "20000000-0000-4000-8000-000000000002";
const worker = "20000000-0000-4000-8000-0000000000aa";
const original = messageReference(worker, "result");
const mine = (messageId: string) => messageReference(chat.chatId, messageId);

/** What the chat's session shows now, and the turns it runs. */
const live: { parts: UiPart[]; turnIds: string[] } = { parts: [], turnIds: [] };

const pending = (fields: Partial<PendingReport> = {}) =>
  Effect.flatMap(SessionFamilyStorage, (storage) =>
    storage.deferReferenceNotice({
      id,
      recipientSessionId: chat.chatId,
      text: "The queue is serialized.",
      admissions: 40,
      ...fields,
    }),
  );
/** The report starts a turn of its own, which the chat shows as one line. */
const received = (turnId: string, at: number, reportId = id) =>
  rememberReceived(
    chat,
    "session",
    {
      turnId,
      text: "Cake session updates",
      internal: {
        _tag: "UpdateBatch",
        notices: [],
        sessionReports: [
          {
            id: reportId,
            sessionId: worker,
            title: "Worker",
            text: "The queue is serialized.",
            ref: messageReference(worker, `result-${reportId}`),
          },
        ],
      } satisfies InternalInput,
    },
    at,
  );
const acknowledge = (
  told: { communicatedRef: string } | { communicatedText: string },
  ids = [id],
  caller = chat.chatId,
) => reports.acknowledge(caller, { ids, disposition: "communicated", ...told }).pipe(Effect.scoped);
const waiting = Effect.flatMap(SessionFamilyStorage, (storage) => storage.state()).pipe(
  Effect.map(({ deferredReferences }) => (deferredReferences ?? []).map((report) => report.id)),
);
const refused = Effect.fnUntraced(function* (
  reason: string,
  attempt: ReturnType<typeof acknowledge>,
) {
  const before = yield* waiting;
  expect((yield* Effect.flip(attempt)).message).toContain(reason);
  expect(yield* waiting).toEqual(before);
});

const run = <A, E, R>(use: Effect.Effect<A, E, R>) => {
  live.parts = [];
  live.turnIds = [];
  const handle = {
    snapshot: () => Effect.succeed({ ...snapshot, parts: live.parts }),
    currentTurnIds: () => Effect.succeed(live.turnIds),
  } satisfies Partial<CakeSessionHandle>;
  return withPermanentChats(
    use.pipe(
      Effect.provide(
        Layer.merge(
          familyStorageHarness().layer,
          fakeCakeSessionRuntimes({
            // Everything else about the session is out of reach here.
            acquireSession: () => Effect.succeed(handle as unknown as CakeSessionHandle),
          }),
        ),
      ),
    ),
  );
};

describe("ending the reminder of a report that the user was told about", () => {
  it.effect("accepts the reply of an earlier turn, and nothing brings the report back", () =>
    run(
      Effect.gen(function* () {
        const storage = yield* SessionFamilyStorage;
        yield* pending();
        yield* ask(chat, "asked", 90);
        yield* received("asked", 100);
        yield* answer(chat, "asked", 200);
        yield* ask(chat, "unrelated", 300);

        yield* acknowledge({ communicatedRef: mine("reply-asked") });
        expect(yield* waiting).toEqual([]);
        expect((yield* storage.state()).handledReports).toMatchObject([
          { id, assistantPartId: "reply-asked", disposition: "communicated" },
        ]);
        yield* pending({ admissions: 0 });
        expect(yield* waiting).toEqual([]);
        // A retry of the call changes nothing.
        expect(yield* acknowledge({ communicatedRef: mine("reply-asked") })).toMatchObject({
          alreadyHandled: true,
        });
      }),
    ),
  );

  it.effect("refuses a message that cannot have told the user", () =>
    run(
      Effect.gen(function* () {
        yield* pending();
        yield* ask(chat, "before", 10);
        yield* answer(chat, "before", 20);
        yield* ask(chat, "asked", 90);
        yield* received("asked", 100);
        yield* answer(chat, "asked", 200);
        yield* ask(otherChat, "elsewhere", 190);
        yield* answer(otherChat, "elsewhere", 200);
        yield* ask(sideChat, "aside", 190);
        yield* answer(sideChat, "aside", 200);

        yield* refused("before report", acknowledge({ communicatedRef: mine("reply-before") }));
        yield* refused(
          "of your own",
          acknowledge({ communicatedRef: messageReference(otherChat.chatId, "reply-elsewhere") }),
        );
        for (const messageId of ["reply-elsewhere", "reply-aside", "missing"])
          yield* refused("no message", acknowledge({ communicatedRef: mine(messageId) }));
        yield* refused(
          "Unknown report",
          acknowledge(
            { communicatedRef: messageReference(otherChat.chatId, "reply-elsewhere") },
            [id],
            otherChat.chatId,
          ),
        );
      }),
    ),
  );

  it.effect("refuses the user's own message", () =>
    run(
      Effect.gen(function* () {
        yield* pending();
        yield* received("batch", 100);
        yield* ask(chat, "asked", 200, { messageId: "question" });
        yield* refused("no message", acknowledge({ communicatedRef: mine("question") }));
      }),
    ),
  );

  it.effect("refuses all reports if one is newer than the message", () =>
    run(
      Effect.gen(function* () {
        yield* pending();
        yield* pending({ id: later });
        yield* ask(chat, "asked", 90);
        yield* received("asked", 100);
        yield* answer(chat, "asked", 200);
        yield* received("batch", 300, later);

        const told = { communicatedRef: mine("reply-asked") };
        yield* refused(later, acknowledge(told, [id, later]));
        yield* acknowledge(told);
        expect(yield* waiting).toEqual([later]);
      }),
    ),
  );

  it.effect("refuses what only a minimized turn says, until that turn shows its result", () =>
    run(
      Effect.gen(function* () {
        const memory = yield* ChatMemoryStorage;
        yield* pending();
        yield* received("quiet", 100);
        yield* answer(chat, "quiet", 200);
        yield* refused("minimized", acknowledge({ communicatedRef: mine("reply-quiet") }));

        // The same for the text of a turn that still runs.
        const text = "The queue is serialized already.";
        live.turnIds = ["quiet"];
        live.parts = [
          {
            id: "in",
            kind: "text",
            role: "user",
            text: "Report",
            status: "complete",
            entryId: "in",
          },
          { id: "out", kind: "text", role: "assistant", text, status: "complete", entryId: "out" },
        ];
        yield* refused("minimized", acknowledge({ communicatedText: text }));

        yield* memory.saveShownTurns(chat, ["quiet"], 150);
        yield* acknowledge({ communicatedText: text });
        expect(yield* waiting).toEqual([]);
      }),
    ),
  );

  it.effect("accepts the Latest update of a to-do on the chat's list, written since", () =>
    run(
      Effect.gen(function* () {
        yield* pending();
        yield* TestClock.setTime(50);
        const own = yield* todos.create(project, { title: "Queue", description: "Investigating." });
        const empty = yield* todos.create(project, { title: "Empty", description: "" });
        yield* received("quiet", 100);
        yield* TestClock.setTime(200);
        const foreign = yield* todos.create(otherProject, { title: "Oven", description: "Hot." });

        const told = { communicatedRef: todoLink(own.id) };
        yield* refused("before report", acknowledge(told));
        // Another change leaves the old text, so it tells the user nothing new.
        yield* todos.update(project, { id: own.id, expectedRevision: 0, title: "The queue" });
        yield* refused("before report", acknowledge(told));
        yield* refused("no Latest update", acknowledge({ communicatedRef: todoLink(empty.id) }));
        yield* refused(
          "not on this chat's list",
          acknowledge({ communicatedRef: todoLink(foreign.id) }),
        );
        yield* refused(
          "not on this chat's list",
          acknowledge({ communicatedRef: todoLink(later) }),
        );

        yield* todos.update(project, {
          id: own.id,
          expectedRevision: 1,
          description: "The queue is serialized already.",
          state: "done",
        });
        // A done to-do ends nothing by itself.
        expect(yield* waiting).toEqual([id]);
        yield* acknowledge(told);
        expect(yield* waiting).toEqual([]);
      }),
    ),
  );

  it.effect("dates a subagent's report by its original, and refuses one it cannot date", () =>
    run(
      Effect.gen(function* () {
        const memory = yield* ChatMemoryStorage;
        const agent = subagentLink(chat.chatId, worker);
        const ref = subagentLink(chat.chatId, worker, "result");
        const source = {
          kind: "subagent" as const,
          handleId: worker,
          sessionId: "private",
          task: "Check the queue",
          status: "complete",
          messageId: "result",
        };
        yield* pending({ source });
        yield* ask(chat, "asked", 10);
        yield* answer(chat, "asked", 20);
        yield* ask(chat, "again", 190);
        yield* answer(chat, "again", 200);
        yield* refused("does not know", acknowledge({ communicatedRef: mine("reply-again") }));

        yield* memory.saveAgentMessages([
          {
            chatId: otherChat.chatId,
            key: ref,
            direction: "received",
            agent,
            agentTitle: "Check the queue",
            text: "The queue is serialized.",
            ref,
            createdAt: 100,
            sourceSessionId: "other-session",
            otherwise: topicNamed("queue"),
          },
        ]);
        yield* refused("before report", acknowledge({ communicatedRef: mine("reply-asked") }));
        yield* acknowledge({ communicatedRef: mine("reply-again") });
        expect(yield* waiting).toEqual([]);
      }),
    ),
  );

  it.effect("cannot end a report that is held for the user's click", () =>
    run(
      Effect.gen(function* () {
        const item = yield* todos.create(project, { title: "Queue", description: "" });
        yield* pending({ attentionTodoId: item.id, admissions: 0 });
        yield* received("quiet", 100);
        yield* ask(chat, "asked", 190);
        yield* answer(chat, "asked", 200);
        yield* refused("Unknown report", acknowledge({ communicatedRef: mine("reply-asked") }));
      }),
    ),
  );

  it.effect("works in a Project Session, which shows every turn", () =>
    run(
      Effect.gen(function* () {
        const memory = yield* ChatMemoryStorage;
        const caller = "project-session";
        yield* pending({ recipientSessionId: caller });
        yield* memory.capture({
          chatId: chat.chatId,
          sessionId: caller,
          integration: "pi",
          title: "Parser",
          messages: [
            {
              role: "assistant",
              messageId: "early",
              text: "Starting.",
              createdAt: 50,
              turnId: "a",
            },
            {
              role: "assistant",
              messageId: "told",
              text: "Serialized.",
              createdAt: 200,
              turnId: "b",
            },
          ],
          agents: [
            {
              key: id,
              direction: "received",
              agent: `cake://session/${worker}`,
              agentTitle: "Worker",
              text: "The queue is serialized.",
              ref: original,
              createdAt: 100,
              turnId: "b",
            },
          ],
        });
        const told = (messageId: string) =>
          acknowledge({ communicatedRef: messageReference(caller, messageId) }, [id], caller);
        yield* refused("before report", told("early"));
        yield* told("told");
        expect(yield* waiting).toEqual([]);
      }),
    ),
  );

  it("takes one place where the user was told, as a link to a message or a to-do", () => {
    const accepts = (told: object) =>
      Schema.is(PendingReportAcknowledge)({ ids: [id], disposition: "communicated", ...told });
    expect(accepts({ communicatedText: "Done." })).toBe(true);
    expect(accepts({ communicatedRef: mine("m1") })).toBe(true);
    expect(accepts({ communicatedRef: todoLink(id) })).toBe(true);
    expect(accepts({})).toBe(false);
    expect(accepts({ communicatedText: "Done.", communicatedRef: mine("m1") })).toBe(false);
    for (const ref of ["m1", `cake://session/${worker}`, subagentLink(worker, id, "m1")])
      expect(accepts({ communicatedRef: ref })).toBe(false);
  });
});
