import { Clock, Effect, Option, Schema } from "effect";
import type {
  IntegrationHistory,
  IntegrationMessage,
  Json,
  SessionBinding,
} from "../../integration-sdk";
import { artifactPointerSchema } from "../../contracts/artifacts/artifact-contract";
import {
  messageReference,
  MessageListResult,
  MessageReadResult,
  MessageListInput,
  type MessageReadInput,
  type MessageMetadata,
} from "../../contracts/conversations/message-reference";
import { readMessageSender } from "../../contracts/conversations/message-sender";
import type { ChatConfiguration } from "../../contracts/conversations/session-contract";
import { jsonObjectSchema } from "../../contracts/serialization/json-contract";
import { toJsonValue } from "../../utils/to-json-value";
import { SessionBindingStorage, type ForkContinuation } from "../storage/SessionBindingStorage";
import { SessionCardStorage } from "../storage/SessionCardStorage";
import { cardPointers, cardsThrough, loadSessionCards } from "./cards";
import { historyBinding, historyForTarget, type HistoryTarget } from "./history";
import { integrationMessages } from "./projection";
import { IntegrationRegistry } from "./IntegrationRegistry";

/** Why an integration's saved history gave no answer. */
export class IntegrationHistoryError extends Schema.TaggedError<IntegrationHistoryError>()(
  "IntegrationHistoryError",
  {
    integrationId: Schema.String,
    reason: Schema.Literals([
      /** The integration is not installed, or keeps no history. */
      "unavailable",
      /** The integration itself failed, or does not have what was asked for. */
      "failed",
      /** It answered with messages of another session. */
      "wrong-source",
    ]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

/** Exact originals and cold forks do not need a live runtime lease. */
const withHistory = Effect.fn("IntegrationHistory.withHistory")(function* <A>(
  target: HistoryTarget,
  use: (history: IntegrationHistory, binding: SessionBinding) => Promise<A>,
) {
  const storage = yield* Effect.serviceOption(SessionBindingStorage);
  const binding = yield* historyBinding(Option.getOrUndefined(storage), target);
  const value = yield* withBinding(target, binding, use);
  return { integrationId: binding.integrationId, value };
});

const withBinding = Effect.fn("IntegrationHistory.withBinding")(function* <A>(
  target: HistoryTarget,
  binding: SessionBinding,
  use: (history: IntegrationHistory, binding: SessionBinding) => Promise<A>,
) {
  const registry = yield* Effect.serviceOption(IntegrationRegistry);
  const history = Option.isSome(registry)
    ? (yield* registry.value.reader(binding.integrationId)).history
    : undefined;
  if (!history)
    return yield* new IntegrationHistoryError({
      integrationId: binding.integrationId,
      reason: "unavailable",
      message: `History unavailable for integration ${binding.integrationId}`,
    });
  return yield* Effect.tryPromise({
    try: (signal) => use(historyForTarget(history, target, signal), binding),
    catch: (cause) =>
      new IntegrationHistoryError({
        integrationId: binding.integrationId,
        reason: "failed",
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });
});

type ListQuery = MessageListInput & { readonly entryId?: string };
type ReadQuery = Omit<MessageReadInput, "ref"> & { entryId: string };
const queryOptions = (query: ListQuery | ReadQuery) =>
  Schema.decodeUnknownSync(jsonObjectSchema)(toJsonValue(query));
const metadata = (sessionId: string, message: IntegrationMessage): MessageMetadata => {
  const ref = messageReference(sessionId, message.id);
  const sender = message.role === "user" ? readMessageSender(message.sender) : undefined;
  return {
    sessionId,
    entryId: message.id,
    ref,
    link: ref,
    active: true,
    parentId: null,
    timestamp: message.timestamp === undefined ? "" : new Date(message.timestamp).toISOString(),
    role: message.role === "tool" ? "toolResult" : message.role,
    ...(sender ? { sender } : null),
    hasImages: false,
    inputRefs: [],
  };
};

const asObject = (value: Json | undefined) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(jsonObjectSchema)(value));
/** An integration's own pages name people too. An unusable sender never costs the page. */
const withReadSender = (value: Json): Json => {
  const item = asObject(value);
  if (item?.sender === undefined) return value;
  const { sender, ...message } = item;
  const read = item.role === "user" ? readMessageSender(sender) : undefined;
  return { ...message, ...(read ? { sender: { ...read } } : null) };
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
  const { integrationId, value } = yield* withHistory(target, async (history, binding) => {
    if (history.listMessages) {
      const page = asObject(
        await history.listMessages(binding, target.workingDirectory, queryOptions(input)),
      );
      return Array.isArray(page?.messages)
        ? { ...page, messages: page.messages.map(withReadSender) }
        : page;
    }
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
    return yield* new IntegrationHistoryError({
      integrationId,
      reason: "wrong-source",
      message: "The integration returned messages for a different source",
    });
  return page;
});

export const readOriginal = Effect.fn("IntegrationHistory.readOriginal")(function* (
  target: HistoryTarget,
  input: ReadQuery,
) {
  const { integrationId, value } = yield* withHistory(target, async (history, binding) => {
    if (history.readMessage) {
      const page = asObject(
        await history.readMessage(binding, target.workingDirectory, queryOptions(input)),
      );
      return page?.message === undefined
        ? page
        : { ...page, message: withReadSender(page.message) };
    }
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
    return yield* new IntegrationHistoryError({
      integrationId,
      reason: "wrong-source",
      message: "The integration returned a different message source",
    });
  return page;
});

export const forkOriginal = Effect.fn("IntegrationHistory.forkOriginal")(function* (
  target: HistoryTarget,
  request: {
    messageId: string;
    title: string;
    destinationWorkingDirectory: string;
    /** Where Cake keeps the copy, if not beside the original. */
    destinationSessionDirectory?: string;
    /** The copy goes on with the original's prompt and tools. */
    fork?: Omit<ForkContinuation, "through">;
    configuration?: ChatConfiguration;
  },
) {
  const cardStorage = yield* Effect.serviceOption(SessionCardStorage);
  const { cards } = yield* loadSessionCards(Option.getOrUndefined(cardStorage), target.sessionId);
  const { messageId, title, destinationWorkingDirectory } = request;
  const sessionDirectory = request.destinationSessionDirectory ?? target.sessionDirectory;
  // Only the built-in Pi integration keeps its transcripts in Cake's session directory.
  const copy = { messageId, title, destinationWorkingDirectory, sessionDirectory };
  const {
    integrationId: integration,
    value: { fork, inherited },
  } = yield* withHistory(target, async (history, binding) => {
    if (!history.fork)
      throw new Error(`Integration ${binding.integrationId} does not support cold workspace forks`);
    return {
      inherited: cards.size
        ? await cardsThrough(
            cards,
            messageId,
            await history.inspect(binding, target.workingDirectory),
            history.page?.bind(history, binding, target.workingDirectory),
          )
        : [],
      fork: await history.fork(binding, target.workingDirectory, copy),
    };
  });
  const nativeRef = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(fork.nativeRef);
  const artifactPointers = yield* Schema.decodeUnknownEffect(Schema.Array(artifactPointerSchema))(
    fork.artifactPointers ?? [],
  );
  const sessionId = integration === "pi" ? nativeRef : crypto.randomUUID();
  const storage = yield* Effect.serviceOption(SessionBindingStorage);
  // The copy's own IDs: an integration may give copied rows new ones.
  const through = request.fork
    ? yield* withBinding(
        { sessionId, workingDirectory: destinationWorkingDirectory, sessionDirectory },
        { sessionId, integrationId: integration, nativeRef },
        async (history, binding) =>
          (await history.inspect(binding, destinationWorkingDirectory))?.parts?.at(-1)?.id,
      )
    : undefined;
  if (Option.isSome(storage)) {
    // Pi keeps the model in its own transcript.
    const configuration =
      integration === "pi"
        ? undefined
        : (request.configuration ?? (yield* storage.value.get(target.sessionId))?.configuration);
    yield* storage.value.bind({
      sessionId,
      integration,
      ...(configuration ? { configuration } : null),
      nativeRef,
      workingDirectory: destinationWorkingDirectory,
      sessionDirectory,
      ...(request.fork ? { fork: { ...request.fork, ...(through ? { through } : null) } } : null),
      createdAt: yield* Clock.currentTimeMillis,
      name: title,
    });
  }
  if (inherited.length && Option.isSome(cardStorage))
    yield* cardStorage.value.put(sessionId, inherited);
  return { sessionId, artifactPointers: [...artifactPointers, ...cardPointers(inherited)] };
});
