import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { discussionHandlers } from "../../src/ipc/server/DiscussionHandlers";
import { projectSessionHandlers } from "../../src/ipc/server/ProjectSessionHandlers";
import { sessionChatHandlers } from "../../src/ipc/server/SessionChatHandlers";
import { remoteBrowser } from "./fixtures/remote-browser";

type Cake = Effect.Success<ReturnType<typeof remoteBrowser>>;

const withCake = (use: (cake: Cake) => Promise<void>) => () =>
  Effect.runPromise(
    remoteBrowser().pipe(
      Effect.flatMap((cake) => Effect.promise(() => use(cake))),
      Effect.scoped,
    ),
  );

const sessionAnchor = {
  path: "session:test",
  view: "session" as const,
  start: { diffLine: 0 },
  end: { diffLine: 0 },
  selectedText: "",
  contextBefore: "",
  contextAfter: "",
  diff: "",
};
const message = (question: string, sessionId: string = randomUUID()) => ({
  sessionId,
  text: `Question ${question}`,
  attachments: [],
  renderUserMessageAsMarkdown: false,
  clientId: randomUUID(),
});

const questions = async (cake: Cake, sessionId: string) =>
  (await cake.transcript(sessionId))
    .filter(({ role, text }) => role === "user" && text.startsWith("Question "))
    .map(({ text }) => text.slice("Question ".length));

const answered = (cake: Cake, sessionId: string, question: string) =>
  vi.waitFor(
    async () =>
      expect((await cake.transcript(sessionId)).map(({ text }) => text)).toContain(
        `Answering ${question}. Done ${question}.`,
      ),
    { timeout: 15_000, interval: 100 },
  );

/** Cake stops after an agent accepted messages, but before it recorded them, and starts again. */
const crash = async (cake: Cake) => {
  const start = await cake.stop();
  cake.forgetDeliveries();
  await start();
};

const startSession = async (cake: Cake, question: string) => {
  const input = { ...message(question), workingDirectory: cake.project };
  const send = () => cake.request(projectSessionHandlers["projectSessions.start"](input));
  expect(await send()).toBe(input.clientId);
  await answered(cake, input.sessionId, question);
  return { ...input, send };
};

describe("Messages that reach Cake more than once", () => {
  it(
    "edits a message once, and answers before the new reply is finished",
    withCake(async (cake) => {
      const { sessionId } = await startSession(cake, "original");
      const entryId = await cake.lastUserEntry(sessionId);
      const edit = { ...message("edited", sessionId), entryId };
      const send = () => cake.request(sessionChatHandlers["sessionChats.editMessage"](edit));
      cake.model.hold();
      expect(await send()).toBe(edit.clientId);
      expect(await send()).toBe(edit.clientId);
      cake.model.release();
      await answered(cake, sessionId, "edited");
      expect(await questions(cake, sessionId)).toEqual(["edited"]);
      await crash(cake);
      expect(await send()).toBe(edit.clientId);
      expect(await questions(cake, sessionId)).toEqual(["edited"]);
      const replies = (await cake.transcript(sessionId)).filter(({ role }) => role === "assistant");
      expect(replies.map(({ text }) => text)).toEqual(["Answering edited. Done edited."]);
    }),
    60_000,
  );

  it(
    "recognises a message after a crash between accepting and recording it",
    withCake(async (cake) => {
      const prompt = message("prompted", CAKE_CHAT_SESSION_ID);
      const chat = { ...message("chat", cake.projectChatId), newSession: {} };
      const session = { ...message("session"), workingDirectory: cake.project };
      const sends = [
        [prompt, () => cake.request(sessionChatHandlers["sessionChats.prompt"](prompt))],
        [chat, () => cake.request(cake.cakeChats["cakeChats.start"](chat))],
        [session, () => cake.request(projectSessionHandlers["projectSessions.start"](session))],
      ] as const;
      for (const [{ clientId }, send] of sends) expect(await send()).toBe(clientId);
      for (const [{ sessionId }] of sends)
        await vi.waitFor(async () => expect(await questions(cake, sessionId)).toHaveLength(1));
      await crash(cake);
      for (const [{ clientId, sessionId, text }, send] of sends) {
        expect(await send()).toBe(clientId);
        expect(await questions(cake, sessionId)).toEqual([text.slice("Question ".length)]);
      }
    }),
    60_000,
  );

  it(
    "starts one side chat for a first message that is sent again after a crash",
    withCake(async (cake) => {
      const { sessionId } = await startSession(cake, "parent");
      const input = {
        parentSessionId: sessionId,
        workingDirectory: cake.project,
        anchor: sessionAnchor,
        text: "Question aside",
        clientId: randomUUID(),
      };
      const send = () => cake.request(discussionHandlers["discussionSessions.start"](input));
      const first = await send();
      expect(first.turnId).toBe(input.clientId);
      await crash(cake);
      const second = await send();
      expect(second.turnId).toBe(input.clientId);
      expect(second.thread.id).toBe(first.thread.id);
      expect(await questions(cake, first.thread.sidecarSessionId!)).toEqual(["aside"]);

      const chatInput = {
        anchor: sessionAnchor,
        text: "Question branch",
        clientId: randomUUID(),
      };
      const branch = () => cake.request(cake.cakeChats["cakeChats.startSideChat"](chatInput));
      // A side chat needs a model, which a chat has after its first message.
      const opening = message("opening", CAKE_CHAT_SESSION_ID);
      await cake.request(sessionChatHandlers["sessionChats.prompt"](opening));
      await answered(cake, CAKE_CHAT_SESSION_ID, "opening");
      const branched = await branch();
      await crash(cake);
      const repeated = await branch();
      expect(repeated.thread.id).toBe(branched.thread.id);
      expect(await questions(cake, branched.thread.sidecarSessionId!)).toEqual(
        expect.arrayContaining(["branch"]),
      );
      expect(cake.model.questions.filter((item) => item === "branch")).toHaveLength(1);
    }),
    90_000,
  );

  it(
    "delivers a second message that was sent before the session had started",
    withCake(async (cake) => {
      const first = { ...message("one"), workingDirectory: cake.project };
      const second = { ...first, text: "Question two", clientId: randomUUID() };
      const send = (input: typeof first) =>
        cake.request(projectSessionHandlers["projectSessions.start"](input));
      cake.model.hold();
      expect(await send(first)).toBe(first.clientId);
      expect(await send(second)).toBe(second.clientId);
      cake.model.release();
      await answered(cake, first.sessionId, "two");
      expect(await questions(cake, first.sessionId)).toEqual(["one", "two"]);
    }),
    60_000,
  );

  it(
    "leaves a resolved session resolved when a message is checked or taken back",
    withCake(async (cake) => {
      const { sessionId, clientId } = await startSession(cake, "resolved");
      await cake.request(projectSessionHandlers["projectSessions.resolve"]({ sessionId }));
      const resolved = async () =>
        (await cake.request(projectSessionHandlers["projectSessions.lookup"]({ sessionId })))
          .resolved;
      expect(await resolved()).toBe(true);
      cake.forgetDeliveries();
      const check = (messageId: string) =>
        cake.request(sessionChatHandlers["sessionChats.checkMessage"]({ sessionId, messageId }));
      const takeBack = (messageId: string) =>
        cake.request(sessionChatHandlers["sessionChats.withdrawMessage"]({ sessionId, messageId }));
      expect(await check(clientId)).toBe("delivered");
      expect(await takeBack(clientId)).toBe("delivered");
      const unsent = randomUUID();
      expect(await check(unsent)).toBe("unknown");
      expect(await takeBack(unsent)).toBe("withdrawn");
      expect(await resolved()).toBe(true);
    }),
    60_000,
  );
});
