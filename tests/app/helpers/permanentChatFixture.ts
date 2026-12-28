import { Effect, Layer, Schema } from "effect";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import {
  CAKE_CHAT_SESSION_ID,
  memorySideChatId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { ChatSubjectTarget } from "../../../src/contracts/cake-chats/chat-memory";
import { upsertProject } from "../../../src/domain/application/application";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { rememberReply, rememberUserMessage } from "../../../src/domain/cake-chats/chatMemory";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import {
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
  type ChatScope,
} from "../../../src/services/storage/ChatMemoryStorage";

/** The program that runs Cake's queries. This Node may be too old to lock a database. */
export const electronAsNode = Schema.decodeUnknownSync(Schema.String)(
  createRequire(import.meta.url)("electron"),
);

export const project = "/work/cake";
export const otherProject = "/work/bakery";
export const chat: ChatScope = { chatId: projectChatSessionId(project) };
export const otherChat: ChatScope = { chatId: projectChatSessionId(otherProject) };
export const cakeChat: ChatScope = { chatId: CAKE_CHAT_SESSION_ID };
export const sideChat: ChatScope = {
  ...chat,
  sideChatId: memorySideChatId(chat.chatId, "33333333-3333-4333-8333-333333333333"),
};

/** Two projects and global Cake Chat, each with a session that has run, and one side chat. */
export const withPermanentChats = <A, E, R>(
  use: Effect.Effect<A, E, R>,
): Effect.Effect<A, unknown, Exclude<R, ApplicationState | ChatMemoryStorage>> =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "cake-permanent-chats-"))),
      (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
    );
    let saved = defaultApplicationState();
    const application = ApplicationState.layer.pipe(
      Layer.provide(
        Layer.succeed(ApplicationStorage, {
          load: () => Effect.sync(() => ({ state: saved, source: "current" as const })),
          save: (next) =>
            Effect.sync(() => {
              saved = next;
            }),
        }),
      ),
    );
    return yield* Effect.gen(function* () {
      yield* upsertProject(project, "Cake");
      yield* upsertProject(otherProject, "Bakery");
      const memory = yield* ChatMemoryStorage;
      for (const [sessionId, scope] of [
        ["session", chat],
        ["other-session", otherChat],
        ["cake-chat-session", cakeChat],
        ["side-session", sideChat],
      ] as const)
        yield* memory.startSource({
          ...scope,
          sessionId,
          integration: "pi",
          startedAt: 1,
          reason: scope.sideChatId ? "fork" : "first",
        });
      return yield* use;
    }).pipe(
      Effect.provide(
        Layer.merge(application, makeChatMemoryStorageLive(directory, { node: electronAsNode })),
      ),
    );
  }).pipe(Effect.scoped);

const sessionOf = ({ chatId, sideChatId }: ChatScope) => {
  if (sideChatId) return "side-session";
  if (chatId === otherChat.chatId) return "other-session";
  return chatId === cakeChat.chatId ? "cake-chat-session" : "session";
};

interface Said {
  readonly text?: string;
  readonly attached?: string;
  readonly original?: string;
  readonly subject?: ChatSubjectTarget;
  readonly sourceSessionId?: string;
  readonly messageId?: string;
}
export const ask = (
  scope: ChatScope,
  turnId: string,
  createdAt: number,
  { text = `question ${turnId}`, sourceSessionId = sessionOf(scope), ...rest }: Said = {},
) => rememberUserMessage(scope, { turnId, createdAt, text, sourceSessionId, ...rest });

export const answer = (
  scope: ChatScope,
  turnId: string,
  createdAt: number,
  {
    text = `answer ${turnId}`,
    sourceSessionId = sessionOf(scope),
    messageId = `reply-${turnId}`,
    ...rest
  }: Said = {},
) => rememberReply(scope, { turnId, createdAt, text, sourceSessionId, messageId, ...rest });

export const topicNamed = (id: string, title = `Topic ${id}`): ChatSubjectTarget => ({
  _tag: "NewTopic",
  id: `topic-${id}`,
  title,
});
