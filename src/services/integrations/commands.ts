import { Effect, Schema } from "effect";
import {
  IdleCompactionResult,
  toolPruneUnsupportedMessage,
} from "../../contracts/project-sessions/session-compaction";
import {
  PiPendingMessages,
  PiQueuedMessages,
} from "../../contracts/conversations/pending-message-data";
import { ContextInspection } from "../../contracts/conversations/context-inspection";
import { keepModelUnavailable } from "../../contracts/conversations/model-unavailable";
import { SessionModelSwitchStatus } from "../../contracts/conversations/session-model-switch";
import { QueuedSessionCommandReceipt } from "../../contracts/conversations/session-query-data";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { SessionRuntimeError, type CakeSessionHandle } from "../integrations/CakeSessionRuntimes";
import { carryOperation } from "../../utils/promise-operation";
import { toJsonValue } from "../../utils/to-json-value";
import type {
  IntegrationSession,
  IntegrationHost,
  SessionBinding,
  IntegrationInput,
  IntegrationRun,
} from "../../integration-sdk";
import type { IntegrationAction } from "./actions";
import type { SessionBindingStorage } from "../storage/SessionBindingStorage";

export function runtimeError(operation: string, cause: unknown) {
  return cause instanceof SessionRuntimeError
    ? cause
    : new SessionRuntimeError({
        operation,
        message: cause instanceof Error ? cause.message : String(cause),
        ...keepModelUnavailable(cause),
      });
}
export function run<A>(operation: string, f: (signal: AbortSignal) => Promise<A>) {
  return Effect.flatMap(carryOperation, (carry) =>
    Effect.tryPromise({
      try: (signal) => carry(() => f(signal)),
      catch: (error) => runtimeError(operation, error),
    }),
  );
}
export const unsupported = (operation: string) =>
  Effect.fail(runtimeError(operation, `This integration does not support ${operation}`));

const scheduledReceipt = Schema.UndefinedOr(
  Schema.Union([
    Schema.Struct({ status: Schema.Literal("consumed"), consumedAt: Schema.Number }),
    Schema.Struct({ status: Schema.Literal("pending") }),
    Schema.Struct({ status: Schema.Literal("canceled") }),
    Schema.Struct({ status: Schema.Literal("failed"), message: Schema.String }),
  ]),
);
const reviewContext = Schema.Struct({
  sessionId: Schema.String,
  sessionFile: Schema.String,
  leafId: Schema.optionalKey(Schema.String),
  systemPrompt: Schema.optionalKey(Schema.String),
  activeTools: Schema.optionalKey(Schema.mutable(Schema.Array(Schema.String))),
  model: Schema.optionalKey(Schema.Struct({ provider: Schema.String, id: Schema.String })),
});
const invocation = Schema.Struct({
  json: Schema.Json,
  text: Schema.String,
  content: Schema.mutable(
    Schema.Array(
      Schema.Union([
        Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
        Schema.Struct({
          type: Schema.Literal("image"),
          data: Schema.String,
          mimeType: Schema.Literals(["image/png", "image/jpeg", "image/webp", "image/gif"]),
        }),
      ]),
    ),
  ),
  details: Schema.Json,
  structuredContent: Schema.Json,
});

function pending(items: readonly IntegrationInput[]): PiPendingMessages {
  return Schema.decodeUnknownSync(PiPendingMessages)({
    items: items.map(({ text, delivery, turnId, metadata }, i) => {
      const cross = parseCrossSessionMessage(text);
      return {
        itemId: turnId,
        ...(metadata?.itemId ? null : { turnId, partId: turnId }),
        position: i + 1,
        state: "queued",
        ...(cross ? { crossSession: cross.metadata } : null),
        ...metadata,
        text,
        lane: delivery === "steer" ? "steering" : "follow-up",
      };
    }),
  });
}

type Commands = Pick<
  CakeSessionHandle,
  | Exclude<IntegrationAction, "setRuntimeSetting">
  | "setPiSetting"
  | "listQueuedMessages"
  | "pendingMessages"
  | "setQueuePaused"
  | "updateQueuedMessage"
  | "removeQueuedMessage"
>;
export function sessionCommands<ChangeError>(
  session: IntegrationSession,
  binding: SessionBinding,
  host: IntegrationHost,
  storage: SessionBindingStorage["Service"],
  active: () => string[],
  changed: Effect.Effect<void, ChangeError>,
  refreshQueue: Effect.Effect<void>,
  endRun: (
    confirmSharedRun: string | undefined,
    end: (run: Pick<IntegrationRun, "id"> | undefined) => Promise<void>,
  ) => Promise<void>,
): Commands {
  const { queue } = session;
  const supports = (action: IntegrationAction) => session.extensions?.includes(action) === true;
  const command = <A>(
    action: IntegrationAction,
    schema: Schema.Decoder<A>,
    args: readonly unknown[],
  ) => {
    const invoke = session.invoke?.bind(session);
    if (!invoke || !supports(action))
      return action === "toolPrune" || action === "toolPruneIfIdle"
        ? Effect.fail(runtimeError(action, toolPruneUnsupportedMessage))
        : unsupported(action);
    return run(action, (signal) =>
      invoke(
        action,
        args.map((value) => (value === undefined ? null : toJsonValue(value))),
        signal,
      ),
    ).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError((error) => runtimeError(action, error)),
    );
  };
  const send = (action: IntegrationAction, ...args: readonly unknown[]) =>
    command(action, Schema.Void, args);
  const list = () =>
    queue ? run("queue", () => queue.list()) : Effect.succeed<readonly IntegrationInput[]>([]);
  const visible = (item: IntegrationInput) =>
    item.displayText ??
    (Schema.is(Schema.String)(item.metadata?.queueText) ? item.metadata.queueText : item.text);
  const queued = () =>
    list().pipe(
      Effect.map((items) => ({
        steering: items.filter((i) => i.delivery === "steer").map(visible),
        followUp: items.filter((i) => i.delivery === "follow-up").map(visible),
      })),
    );
  const update = (
    action: IntegrationAction,
    args: readonly unknown[],
    operation?: () => Promise<void>,
  ) =>
    operation
      ? run(action, operation).pipe(
          Effect.tap(() => refreshQueue),
          Effect.andThen(queued),
        )
      : command(action, PiQueuedMessages, args);
  const change = (action: string, operation?: () => Promise<void>) =>
    operation
      ? run(action, operation).pipe(
          Effect.tap(() => refreshQueue),
          Effect.andThen(queued),
        )
      : unsupported(action);
  const clear = (steering: boolean) =>
    update(
      steering ? "cancelSteering" : "clearQueue",
      [],
      queue && !supports(steering ? "cancelSteering" : "clearQueue")
        ? async () => {
            for (const item of await queue.list())
              if (!steering || item.delivery === "steer") await queue.remove(item.turnId);
          }
        : undefined,
    );

  return {
    switchModel: (...args) => command("switchModel", SessionModelSwitchStatus, args),
    modelSwitchStatus: () =>
      supports("modelSwitchStatus")
        ? command("modelSwitchStatus", Schema.UndefinedOr(SessionModelSwitchStatus), []).pipe(
            Effect.orDie,
          )
        : Effect.succeed(undefined),
    currentTurnIds: () =>
      supports("currentTurnIds")
        ? command("currentTurnIds", Schema.Array(Schema.String), []).pipe(Effect.orDie)
        : Effect.sync(active),
    admittedDigestIds: () =>
      supports("admittedDigestIds")
        ? command("admittedDigestIds", Schema.Array(Schema.String), [])
        : Effect.succeed([]),
    cancelScheduledInput: (id) =>
      supports("cancelScheduledInput")
        ? send("cancelScheduledInput", id)
        : queue
          ? run("cancelScheduledInput", () => queue.remove(id)).pipe(Effect.tap(() => refreshQueue))
          : unsupported("cancelScheduledInput"),
    scheduledInputReceipt: (id) =>
      supports("scheduledInputReceipt")
        ? command("scheduledInputReceipt", scheduledReceipt, [id])
        : run("scheduledInputReceipt", async () => {
            if (!session.receipt)
              throw new Error("This integration cannot verify scheduled input receipts");
            const status = await session.receipt(id);
            return !status
              ? undefined
              : status === "consumed"
                ? { status, consumedAt: Date.now() }
                : { status };
          }),
    hasAdmittedInput: (id) =>
      supports("hasAdmittedInput")
        ? command("hasAdmittedInput", Schema.Boolean, [id])
        : run("hasAdmittedInput", async () => !!(await session.receipt?.(id))),
    listQueuedMessages: queued,
    pendingMessages: (includeTransport) =>
      list().pipe(
        Effect.map((items) => {
          const result = pending(items);
          if (!includeTransport) return result;
          // Native Pi item ids survive queue edits; the admission id identifies
          // their owner in a permanent chat. Keep it off the public queue view.
          return {
            items: result.items.map((row, index) => ({ ...row, inputId: items[index]!.turnId })),
          };
        }),
      ),
    reorderPendingMessage: (input) =>
      supports("reorderPendingMessage")
        ? command("reorderPendingMessage", PiPendingMessages, [input])
        : queue?.move
          ? run("reorderPendingMessage", async () => {
              const items = await queue.list();
              const lane = items.find((i) => i.turnId === input.itemId)?.delivery;
              if (!lane) throw new Error("That input is no longer queued");
              const rest = items.filter((i) => i.delivery === lane && i.turnId !== input.itemId);
              await queue.move?.(input.itemId, rest[input.position - 1]?.turnId);
              return pending(await queue.list());
            }).pipe(Effect.tap(() => refreshQueue))
          : unsupported("reorderPendingMessage"),
    clearQueue: () => clear(false),
    cancelSteering: () => clear(true),
    updateQueuedMessage: (id, text) =>
      change("updateQueuedMessage", queue?.edit?.bind(queue, id, text)),
    setQueuePaused: (paused) =>
      queue?.pause
        ? run("pause", queue.pause.bind(queue, paused)).pipe(Effect.tap(() => refreshQueue))
        : unsupported("pause"),
    removeQueuedMessage: (id) => change("removeQueuedMessage", queue?.remove.bind(queue, id)),
    steerQueuedMessage: (id) => update("steerQueuedMessage", [id], queue?.steer?.bind(queue, id)),
    sendQueuedMessageNow: (id, confirmSharedRun) => {
      const sendNow = queue?.sendNow?.bind(queue);
      return update(
        "sendQueuedMessageNow",
        [id],
        id && sendNow
          ? () => endRun(confirmSharedRun, (run) => (run ? sendNow(id, run) : sendNow(id)))
          : undefined,
      );
    },
    editMessage: (...args) => send("editMessage", ...args),
    setUserMessageMarkdown: (...args) => send("setUserMessageMarkdown", ...args),
    queueCommand: (input) => command("queueCommand", QueuedSessionCommandReceipt, [input]),
    inspectSession: Effect.fn("Integrations.inspectSession")((query) => {
      if (supports("inspectSession")) return command("inspectSession", Schema.Json, [query]);
      // Every integration's queue is readable; other views need the integration's own support.
      if (query.kind === "pending")
        return list().pipe(Effect.map((items) => toJsonValue(pending(items))));
      if (query.kind !== "context-outline") return unsupported("inspectSession");
      const outline = session.contextOutline?.bind(session);
      if (!outline)
        return Effect.succeed({
          sources: [],
          unavailable: "This integration doesn’t tell Cake what it sends to the model.",
        });
      return run("contextOutline", outline).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ContextInspection)),
        Effect.map(toJsonValue),
        Effect.mapError((error) => runtimeError("contextOutline", error)),
      );
    }),
    executeCommand: (...args) => command("executeCommand", Schema.UndefinedOr(Schema.String), args),
    setModel: (provider, modelId) =>
      !supports("setModel") && session.configure
        ? run("configure", session.configure.bind(session, { provider, modelId }))
        : send("setModel", provider, modelId),
    setFastMode: (enabled) => send("setFastMode", enabled),
    setThinkingLevel: (level) => send("setThinkingLevel", level),
    setPiSetting: (update) => send("setRuntimeSetting", update),
    navigate: (...args) => send("navigate", ...args),
    compact: (...args) => send("compact", ...args),
    compactIfIdle: (...args) => command("compactIfIdle", IdleCompactionResult, args),
    toolPruneIfIdle: () => command("toolPruneIfIdle", IdleCompactionResult, []),
    rename: (name, onlyIfUnnamed) =>
      supports("rename")
        ? send("rename", name, onlyIfUnnamed)
        : Effect.gen(function* () {
            if (onlyIfUnnamed && (yield* storage.get(binding.sessionId))?.name) return;
            yield* storage.updateMetadata(binding.sessionId, { name });
            yield* changed;
          }).pipe(Effect.mapError((error) => runtimeError("rename", error))),
    toolPrune: (id) =>
      command(
        "toolPrune",
        Schema.Struct({ sessionId: Schema.String, sessionFile: Schema.String }),
        [id],
      ),
    reviewParentContext: () => command("reviewParentContext", reviewContext, []),
    notifySubagentCompletion: (...args) => send("notifySubagentCompletion", ...args),
    reload: () => send("reload"),
    publishSessionChanged: () =>
      supports("publishSessionChanged")
        ? send("publishSessionChanged")
        : changed.pipe(Effect.mapError((error) => runtimeError("publishSessionChanged", error))),
    callCakeOperation: (name, input) => {
      if (supports("callCakeOperation"))
        return command("callCakeOperation", Schema.Json, [name, input]);
      const cake = host.tools?.find((tool) => tool.name === "cake");
      return cake
        ? run("callCakeOperation", (signal) => cake.execute({ command: name, input }, signal)).pipe(
            Effect.map(toJsonValue),
          )
        : unsupported("callCakeOperation");
    },
    callCakeTool: (...args) => command("callCakeTool", invocation, args),
    dispatchExtensionCompanionAction: (...args) =>
      send("dispatchExtensionCompanionAction", ...args),
  };
}
