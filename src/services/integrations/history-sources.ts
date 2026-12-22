import { Clock, Effect, Option, Schema } from "effect";
import type { IntegrationHistory, IntegrationMessage, SessionBinding } from "../../integration-sdk";
import { artifactPointerSchema } from "../../contracts/artifacts/artifact-contract";
import {
  messageReference,
  MessageListResult,
  MessageReadResult,
  MessageListInput,
  type MessageReadInput,
  type MessageMetadata,
} from "../../contracts/conversations/message-reference";
import { jsonObjectSchema } from "../../contracts/serialization/json-contract";
import { toJsonValue } from "../../utils/to-json-value";
import { SessionBindingStorage } from "../storage/SessionBindingStorage";
import { SessionCardStorage } from "../storage/SessionCardStorage";
import { cardPointers, cardsThrough, loadSessionCards } from "./cards";
import { historyBinding, historyForTarget, type HistoryTarget } from "./history";
import { integrationMessages } from "./projection";
import { IntegrationRegistry } from "./IntegrationRegistry";

/** Exact originals and cold forks do not need a live runtime lease. */
const withHistory = Effect.fn("IntegrationHistory.withHistory")(function* <A>(
  target: HistoryTarget,
  use: (history: IntegrationHistory, binding: SessionBinding) => Promise<A>,
) {
  const storage = yield* Effect.serviceOption(SessionBindingStorage);
  const registry = yield* Effect.serviceOption(IntegrationRegistry);
  const binding = yield* historyBinding(Option.getOrUndefined(storage), target);
  const history = Option.isSome(registry)
    ? (yield* registry.value.reader(binding.integrationId)).history
    : undefined;
  if (!history)
    return yield* Effect.fail(
      new Error(`History unavailable for integration ${binding.integrationId}`),
    );
  return yield* Effect.tryPromise({
    try: (signal) => use(historyForTarget(history, target, signal), binding),
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });
});

type ListQuery = MessageListInput & { readonly entryId?: string };
type ReadQuery = Omit<MessageReadInput, "ref"> & { entryId: string };
const queryOptions = (query: ListQuery | ReadQuery) =>
  Schema.decodeUnknownSync(jsonObjectSchema)(toJsonValue(query));
const metadata = (sessionId: string, message: IntegrationMessage): MessageMetadata => {
  const ref = messageReference(sessionId, message.id);
  return {
    sessionId,
    entryId: message.id,
    ref,
    link: ref,
    active: true,
    parentId: null,
    timestamp: message.timestamp === undefined ? "" : new Date(message.timestamp).toISOString(),
    role: message.role === "tool" ? "toolResult" : message.role,
    hasImages: false,
    inputRefs: [],
  };
};

/** A message query as an integration's own `listMessages` or `readMessage` receives it. */
export const MessageQuery = Schema.Struct({
  ...MessageListInput.fields,
  sessionId: Schema.optionalKey(Schema.String),
  entryId: Schema.optionalKey(Schema.String),
  maxChars: Schema.optionalKey(Schema.Int),
});
type MessageQuery = typeof MessageQuery.Type;

/** One page of a complete list of originals. */
export function listMessages(
  sessionId: string,
  originals: readonly IntegrationMessage[],
  { entryId, roles, branch = "active", offset = 0, limit = 25 }: MessageQuery,
) {
  const messages = originals
    .filter((item) => !entryId || entryId === item.id)
    .map((item) => metadata(sessionId, item))
    .filter((item) => !roles || roles.some((role) => role === item.role));
  const end = offset + limit;
  return {
    sessionId,
    branch,
    offset,
    total: messages.length,
    nextOffset: end < messages.length ? end : null,
    messages: messages.slice(offset, end),
  };
}

/** A slice of one original's exact text. */
export function readMessage(
  sessionId: string,
  originals: readonly IntegrationMessage[],
  { entryId, offset = 0, maxChars = 4000 }: MessageQuery,
) {
  const original = originals.find((item) => item.id === entryId);
  if (!original) throw new Error("The referenced message is unavailable in this session");
  const text = original.text.slice(offset, offset + maxChars);
  const totalChars = original.text.length;
  const nextOffset = offset + text.length < totalChars ? offset + text.length : null;
  return {
    message: metadata(sessionId, original),
    text,
    offset,
    totalChars,
    nextOffset,
    truncated: offset > 0 || nextOffset !== null,
  };
}

/** Integrations with linear, unpaged history need only implement inspect. Do not
 * mistake a partial snapshot for a complete catalog of originals. */
export const listOriginals = Effect.fn("IntegrationHistory.listOriginals")(function* (
  target: HistoryTarget,
  input: ListQuery,
) {
  const value = yield* withHistory(target, async (history, binding) => {
    if (history.listMessages)
      return history.listMessages(binding, target.workingDirectory, queryOptions(input));
    const snapshot = await history.inspect(binding, target.workingDirectory);
    if (!snapshot || snapshot.cursor !== undefined)
      throw new Error("The integration does not provide a complete message list");
    return listMessages(binding.sessionId, integrationMessages(snapshot), input);
  });
  const page = yield* Schema.decodeUnknownEffect(MessageListResult)(value);
  if (
    page.sessionId !== target.sessionId ||
    page.messages.some(
      (item) =>
        item.sessionId !== target.sessionId ||
        item.ref !== messageReference(target.sessionId, item.entryId) ||
        item.link !== item.ref,
    )
  )
    return yield* Effect.fail(
      new Error("The integration returned messages for a different source"),
    );
  return page;
});

export const readOriginal = Effect.fn("IntegrationHistory.readOriginal")(function* (
  target: HistoryTarget,
  input: ReadQuery,
) {
  const value = yield* withHistory(target, async (history, binding) => {
    if (history.readMessage)
      return history.readMessage(binding, target.workingDirectory, queryOptions(input));
    const snapshot = await history.inspect(binding, target.workingDirectory);
    return readMessage(binding.sessionId, snapshot ? integrationMessages(snapshot) : [], input);
  });
  const page = yield* Schema.decodeUnknownEffect(MessageReadResult)(value);
  const ref = messageReference(target.sessionId, input.entryId);
  if (
    page.message.sessionId !== target.sessionId ||
    page.message.entryId !== input.entryId ||
    page.message.ref !== ref ||
    page.message.link !== ref
  )
    return yield* Effect.fail(new Error("The integration returned a different message source"));
  return page;
});

export const forkOriginal = Effect.fn("IntegrationHistory.forkOriginal")(function* (
  target: HistoryTarget,
  request: { messageId: string; title: string; destinationWorkingDirectory: string },
) {
  const cardStorage = yield* Effect.serviceOption(SessionCardStorage);
  const { cards } = yield* loadSessionCards(Option.getOrUndefined(cardStorage), target.sessionId);
  const { fork, integration, inherited } = yield* withHistory(target, async (history, binding) => {
    if (!history.fork)
      throw new Error(`Integration ${binding.integrationId} does not support cold workspace forks`);
    return {
      inherited: cards.size
        ? await cardsThrough(
            cards,
            request.messageId,
            await history.inspect(binding, target.workingDirectory),
            history.page?.bind(history, binding, target.workingDirectory),
          )
        : [],
      fork: await history.fork(binding, target.workingDirectory, request),
      integration: binding.integrationId,
    };
  });
  const nativeRef = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(fork.nativeRef);
  const artifactPointers = yield* Schema.decodeUnknownEffect(Schema.Array(artifactPointerSchema))(
    fork.artifactPointers ?? [],
  );
  const sessionId = integration === "pi" ? nativeRef : crypto.randomUUID();
  const storage = yield* Effect.serviceOption(SessionBindingStorage);
  if (Option.isSome(storage)) {
    // Pi keeps the model in its own transcript.
    const configuration =
      integration === "pi"
        ? undefined
        : (yield* storage.value.get(target.sessionId))?.configuration;
    yield* storage.value.bind({
      sessionId,
      integration,
      ...(configuration ? { configuration } : null),
      nativeRef,
      workingDirectory: request.destinationWorkingDirectory,
      sessionDirectory: target.sessionDirectory,
      createdAt: yield* Clock.currentTimeMillis,
      name: request.title,
    });
  }
  if (inherited.length && Option.isSome(cardStorage))
    yield* cardStorage.value.put(sessionId, inherited);
  return { sessionId, artifactPointers: [...artifactPointers, ...cardPointers(inherited)] };
});
