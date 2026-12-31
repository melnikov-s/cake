import assert from "node:assert/strict";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import { mergeReview } from "../../../src/contracts/worktrees/completion-review";
import { rememberReceived } from "../../../src/domain/cake-chats/chatAgentMessages";
import * as filing from "../../../src/domain/cake-chats/chatMemoryFiling";
import { unseenResults, type HandledReply } from "../../../src/domain/cake-chats/unseenResults";
import * as todos from "../../../src/domain/projects/projectTodos";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ChatMemoryStorage, type ChatScope } from "../../../src/services/storage/ChatMemoryStorage";
import {
  ask,
  chat,
  otherChat,
  project,
  sideChat,
  withPermanentChats,
} from "../helpers/permanentChatFixture";

const link = (sessionId: string) => `cake://session/${sessionId}`;
const input = (turnId: string, text: string, internal?: InternalInput) => ({
  turnId,
  text,
  delivery: "prompt" as const,
  attachments: [],
  markdown: false,
  ...(internal ? { internal } : null),
});
/** A turn, or a message that joins one, with the result of each of these sessions. */
const report = Effect.fnUntraced(function* (turnId: string, ...sessionIds: string[]) {
  const received = input(turnId, "Done", {
    _tag: "UpdateBatch",
    notices: [],
    updates: sessionIds.map((id) => ({
      id: `${turnId}-${id}`,
      text: "Done",
      source: { title: `Worker ${id}`, href: link(id) },
    })),
  });
  yield* rememberReceived(chat, "session", received, 20);
  return received;
});
const asked = (
  inputs: HandledReply["inputs"],
  handled: Partial<HandledReply> = {},
  scope: ChatScope = chat,
) =>
  unseenResults(
    { address: scope.sideChatId ?? scope.chatId, scope },
    {
      inputs,
      shown: new Set(),
      updatedTodos: new Set(),
      flaggedTodos: new Set(),
      withoutResult: new Set(),
      ...handled,
    },
  ).pipe(Effect.map((question) => question?.agents ?? []));

/** The user discusses the first of two to-dos, each with a session of its own. */
const twoTodos = Effect.gen(function* () {
  const todoOf = (title: string, sessionId: string) =>
    todos.create(project, {
      title,
      description: "",
      associations: [{ kind: "session", sessionId, title }],
    });
  const current = (yield* todoOf("Fix the login page", "login")).id;
  const other = (yield* todoOf("Write the changelog", "changelog")).id;
  yield* ask(chat, "t1", 10, { subject: { _tag: "Todo", id: current, chatId: chat.chatId } });
  return { current, other };
});

describe("results that a reply left unseen", () => {
  it.effect("counts an answer in the chat for the current subject only", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* twoTodos;
        const reports = yield* report("r1", "login", "changelog");
        expect(yield* asked([reports])).toEqual([link("login"), link("changelog")]);
        // The user wrote while the agent handled the reports, so the chat shows its text.
        expect(yield* asked([reports, input("t2", "And on phones?")])).toEqual([link("changelog")]);
      }),
    ),
  );

  it.effect("leaves alone what another permanent chat asked for", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* twoTodos;
        const request = input("r1", "What is the state?", {
          _tag: "AgentUpdate",
          update: {
            id: "request",
            text: "What is the state?",
            source: { title: "Bakery", href: link(encodeURIComponent(otherChat.chatId)) },
          },
        });
        expect(yield* asked([request])).toEqual([]);
      }),
    ),
  );

  it.effect("takes an update for the answer only if its to-do asks for the user", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { other } = yield* twoTodos;
        const reports = [yield* report("r1", "changelog")];
        const updatedTodos = new Set([other]);
        expect(yield* asked(reports, { updatedTodos })).toEqual([link("changelog")]);

        // Cake's own notice says that the session finished, and goes when its work is queued.
        const plan = todos.planDelegatedReviews((yield* ApplicationState).snapshot())({
          sessionId: "changelog",
          id: "delegated-completion:r1",
          reason: mergeReview.disabled,
          settledAt: null,
        });
        assert.ok(plan);
        yield* todos.reviewDelegatedResult(plan, Effect.succeed("review"));
        const noticed = yield* todos.read(project, other);
        expect(noticed.needsAttention).toBe(true);
        expect(yield* asked(reports, { updatedTodos })).toEqual([link("changelog")]);

        yield* todos.update(project, {
          id: other,
          expectedRevision: noticed.revision,
          needsAttention: true,
          attentionReason: "Choose the wording.",
          attentionRequestId: "wording",
        });
        expect(yield* asked(reports, { updatedTodos })).toEqual([]);
        // An older request says nothing about this result.
        expect(yield* asked(reports)).toEqual([link("changelog")]);
      }),
    ),
  );

  it.effect("accepts a new to-do for a report that had none", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { other } = yield* twoTodos;
        const reports = [yield* report("r1", "stranger", "changelog")];
        const flagged = (id: string) => ({ flaggedTodos: new Set([other, id]) });
        expect(yield* asked(reports, flagged(other))).toEqual([link("stranger")]);
        expect(yield* asked(reports, flagged("new"))).toEqual([]);
      }),
    ),
  );

  it.effect("asks about a report that came after the agent said there was no result", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* twoTodos;
        const reports = [yield* report("r1", "login"), yield* report("r2", "changelog")];
        expect(yield* asked(reports, { withoutResult: new Set(["r1"]) })).toEqual([
          link("changelog"),
        ]);
      }),
    ),
  );

  it.effect("asks nothing in a side chat, where the user reads every reply", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* twoTodos;
        expect(yield* asked([yield* report("r1", "login")], {}, sideChat)).toEqual([]);
      }),
    ),
  );

  it.effect("lets the answer to its question show the result, which settles Cake's notice", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { current } = yield* twoTodos;
        const memory = yield* ChatMemoryStorage;
        yield* report("r1", "login");
        const question = input("q1", "Decide", {
          _tag: "UpdateBatch",
          notices: [],
          unseenAgents: [link("login")],
        });
        yield* rememberReceived(chat, "session", question, 30);
        expect((yield* filing.reportedTodo(chat, question))?.id).toBe(current);
        // It brings no report of its own, so Cake never asks about its answer.
        expect(yield* asked([question])).toEqual([]);
        expect((yield* memory.backgroundTurns(chat.chatId)).get("q1")).toEqual({ receivedAt: 30 });
        const context = { scope: chat, executingTurnIds: () => Effect.succeed(["q1"]) };
        yield* filing.showResult(context, current);
        expect(yield* memory.wasShown(link("login"), 20)).toBe(true);
      }),
    ),
  );
});
