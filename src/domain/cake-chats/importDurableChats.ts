import { Effect, Option, Result } from "effect";
import type { ChatMessageSave, ChatSubjectTarget } from "../../contracts/cake-chats/chat-memory";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import { isRetiredModel } from "../../contracts/model-presets/retired-model";
import {
  readDurableChatHistory,
  type DurableChatLabel,
  type DurableChatModel,
} from "../../services/storage/DurableChatHistory";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ChatMemoryStorage, derivedTopicId } from "../../services/storage/ChatMemoryStorage";
import type { CakeChatLocation } from "../../services/cake-chats/CakeChatConfiguration";
import { PiModels } from "../../services/pi/PiModels";
import { DurableChatImports } from "../../services/cake-chats/DurableChatImports";
import { chatSourceLocation, projectChatSessionId } from "./cakeChatLocations";
import { todoTarget } from "./chatMemory";

/** Names the old conversation as a source. No integration can open it. */
export const durableSourceId = (chatId: string) => `durable:${chatId}`;

/** Dialogue from before Cake filed messages: one topic per day keeps it readable. */
const dayTitle = (at: number) =>
  `Conversation on ${new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;

/** The model the chat ran on, if it still exists. Otherwise the chat goes on with the default. */
const importedConfiguration = Effect.fn("ImportDurableChats.configuration")(function* (
  chatId: string,
  model: Result.Result<DurableChatModel | undefined, unknown>,
) {
  if (Result.isFailure(model)) {
    yield* Effect.logWarning(
      "Could not read the model of an imported chat",
      { chatId },
      model.failure,
    );
    return undefined;
  }
  const chosen = model.success;
  if (!chosen) return undefined;
  const { provider, modelId } = chosen;
  const models = yield* Effect.serviceOption(PiModels);
  // Signed out, or a catalog that can't be read, says nothing about the choice.
  const gone =
    isRetiredModel(chosen) ||
    (Option.isSome(models) &&
      (yield* models.value.list().pipe(
        Effect.map((all) => !all.some((item) => item.provider === provider && item.id === modelId)),
        Effect.tapError((error) =>
          Effect.logWarning("Could not check the model of an imported chat", { chatId }, error),
        ),
        Effect.orElseSucceed(() => false),
      )));
  if (gone) {
    yield* Effect.logWarning("The model of an imported chat is gone, so it uses the default", {
      chatId,
      provider,
      modelId,
    });
    return undefined;
  }
  const { fastModeSessionIds } = (yield* ApplicationState).snapshot();
  return { ...chosen, fastMode: fastModeSessionIds.includes(chatId) };
});

const importChat = Effect.fn("ImportDurableChats.importChat")(function* (
  chatId: string,
  directory: string,
) {
  const memory = yield* ChatMemoryStorage;
  const sourceSessionId = durableSourceId(chatId);
  if (yield* memory.source(sourceSessionId)) return;
  const history = yield* readDurableChatHistory(directory);
  if (!history) return;
  const todos = new Map<string, ChatSubjectTarget | undefined>();
  const todo = Effect.fnUntraced(function* (id: string) {
    if (!todos.has(id)) todos.set(id, yield* todoTarget(chatId, id));
    return todos.get(id);
  });
  const topic = (id: string, title: string): ChatSubjectTarget => ({
    _tag: "NewTopic",
    id: derivedTopicId(chatId, id),
    title,
  });
  const labelled = Effect.fnUntraced(function* (label: DurableChatLabel) {
    // A to-do that was deleted since leaves its discussion under the heading it had.
    const target = label.todoId === undefined ? undefined : yield* todo(label.todoId);
    return target ?? (label.topic && topic(label.topic.id, label.topic.title));
  });

  const messages: ChatMessageSave[] = [];
  let current: ChatSubjectTarget | undefined;
  for (const { entryId, turnEntryId, label, ...message } of history.messages) {
    const named = label && (yield* labelled(label));
    if (named) current = named;
    const day = dayTitle(message.createdAt);
    messages.push({
      ...message,
      key: `${sourceSessionId}:${entryId}`,
      chatId,
      sourceSessionId,
      messageId: entryId,
      ...(turnEntryId === undefined ? null : { turnId: `${sourceSessionId}:${turnEntryId}` }),
      subject: current ?? topic(day, day),
    });
  }
  const configuration = yield* importedConfiguration(chatId, history.model);
  yield* memory.importSource(
    {
      sessionId: sourceSessionId,
      chatId,
      integration: "pi-durable",
      startedAt: messages[0]?.createdAt ?? 0,
      reason: "import",
    },
    messages,
    configuration,
  );
  yield* Effect.logInfo("Imported a permanent chat", {
    chatId,
    ...(configuration ? { model: `${configuration.provider}/${configuration.modelId}` } : null),
    messages: messages.length,
    skipped: history.skipped,
  });
});

/**
 * Moves the dialogue that a permanent chat had on Pi Durable, and its model, into chat memory, once. Whoever opens
 * or searches a chat calls this first, and goes on when the import has ended. The old database is
 * only read. One that can't be read is logged and tried again on the next start.
 */
export const importDurableChat = Effect.fn("ImportDurableChats.one")(function* (
  global: CakeChatLocation,
  chatId: string,
) {
  const location = yield* chatSourceLocation(global, { chatId });
  if (!location) return;
  yield* (yield* DurableChatImports).once(
    chatId,
    importChat(chatId, location.sessionDirectory).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Could not import a permanent chat", { chatId }, cause),
      ),
    ),
  );
});

/** Every chat, one after another. A chat that somebody opens meanwhile does not wait its turn. */
export const importDurableChats = Effect.fn("ImportDurableChats.all")(function* (
  global: CakeChatLocation,
) {
  const { projects } = (yield* ApplicationState).snapshot();
  for (const chatId of [
    CAKE_CHAT_SESSION_ID,
    ...projects.map(({ path }) => projectChatSessionId(path)),
  ])
    yield* importDurableChat(global, chatId);
});
