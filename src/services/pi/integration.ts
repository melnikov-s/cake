import { Effect, Exit, Schema, Scope, Stream } from "effect";
import { SessionChatConfiguration } from "../../contracts/conversations/conversation-data";
import { TurnStop } from "../../contracts/conversations/turn-stop";
import type {
  CakeIntegration,
  IntegrationObservation,
  IntegrationInput,
  IntegrationQueue,
  IntegrationSession,
} from "../../integration-sdk";
import { ProjectSessionConfiguration } from "../project-sessions/ProjectSessionConfiguration";
import { RuntimeRecoveryInput } from "../storage/RuntimeRecoveryStorage";
import {
  SessionRuntimeError,
  type CakeSessionHandle,
  type CakeSessionRuntimeAcquireOptions,
  type CakeSessionRuntimes,
  type SessionRuntimeTarget,
} from "../integrations/CakeSessionRuntimes";
import { piActions } from "./integration-actions";
import { makePiHistory } from "./integration-history";
import { makePiModels } from "./integration-models";
import { piMessages, piOptions, piSnapshot } from "./integration-projection";

const decodeInput = Schema.decodeUnknownSync(RuntimeRecoveryInput);
function nativeInput(input: IntegrationInput) {
  return decodeInput({
    markdown: false,
    ...input.metadata,
    turnId: input.turnId,
    delivery: input.delivery,
    text: input.text,
    attachments: input.attachments ?? [],
  });
}

/** Use the native edit gate and receipt journal. Never mirror the inbox in Cake. */
function piQueue(handle: CakeSessionHandle): IntegrationQueue {
  const pending = async () => (await Effect.runPromise(handle.pendingMessages(true))).items;
  const matches = (row: Awaited<ReturnType<typeof pending>>[number], id: string) =>
    row.inputId === id || row.itemId === id || row.partId === id || row.turnId === id;
  const find = async (turnId: string) => {
    const items = await pending();
    const item = items.find((row) => matches(row, turnId));
    if (!item) throw new Error(`Input ${turnId} is no longer queued`);
    return { item, items };
  };
  const part = async (turnId: string) => {
    const { item } = await find(turnId);
    if (!item.partId) throw new Error("This input does not support queue edits");
    return item.partId;
  };
  return {
    async list() {
      return (await pending()).map((item) => ({
        turnId: item.inputId ?? item.turnId ?? item.itemId,
        metadata: piOptions({
          itemId: item.itemId,
          partId: item.partId,
          position: item.position,
          state: item.state,
          crossSession: item.crossSession,
          queueText: item.queueText,
          turnId: item.turnId,
        }),
        text: item.text,
        delivery: item.lane === "steering" ? "steer" : "follow-up",
      }));
    },
    async remove(id) {
      await Effect.runPromise(handle.removeQueuedMessage(await part(id)));
    },
    pause: (paused) => Effect.runPromise(handle.setQueuePaused(paused)),
    async edit(id, text) {
      await Effect.runPromise(handle.updateQueuedMessage(await part(id), text));
    },
    async move(id, before) {
      const { item, items } = await find(id);
      if (id === before) return;
      const lane = items.filter((row) => row.lane === item.lane && row.itemId !== item.itemId);
      const index =
        before === undefined ? lane.length : lane.findIndex((row) => matches(row, before));
      if (index < 0) throw new Error("Queue destination is not in this lane");
      await Effect.runPromise(
        handle.reorderPendingMessage({ itemId: item.itemId, position: index + 1 }),
      );
    },
    async sendNow(id) {
      await Effect.runPromise(handle.sendQueuedMessageNow(await part(id)));
    },
  };
}

function observe(handle: CakeSessionHandle, channel: "updates" | "lifecycle", signal: AbortSignal) {
  const canceled = Effect.callback<void>((resume) => {
    const cancel = () => resume(Effect.void);
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", cancel));
  });
  // In both feeds the native subscription precedes the initial read. In
  // particular the lifecycle feed must never force a transcript projection.
  const events =
    channel === "updates"
      ? handle.updates.pipe(
          Stream.map((update): IntegrationObservation => {
            if (update._tag === "Snapshot")
              return { type: "snapshot", snapshot: piSnapshot(update.snapshot) };
            const { event } = update;
            return event.type === "snapshot-updated"
              ? { ...event, snapshot: piSnapshot(event.snapshot) }
              : event;
          }),
        )
      : handle.lifecycle.pipe(
          Stream.map((event): IntegrationObservation => ({
            type: "lifecycle",
            event,
          })),
        );
  return Stream.toAsyncIterable(events.pipe(Stream.interruptWhen(canceled)));
}

function piSession(handle: CakeSessionHandle, lease: Scope.Closeable): IntegrationSession {
  return {
    async snapshot() {
      return piSnapshot(await Effect.runPromise(handle.snapshot()));
    },
    observe: (channel, signal) => observe(handle, channel, signal),
    async submit(input, signal) {
      return Effect.runPromise(
        handle.submit({
          ...nativeInput(input),
          resumeQueue: input.metadata?.resumeQueue === true,
          human: input.metadata?.human === true,
        }),
        { signal },
      );
    },
    async stop(reason) {
      await Effect.runPromise(
        handle.abort(reason === undefined ? undefined : Schema.decodeUnknownSync(TurnStop)(reason)),
      );
    },
    close: () => Effect.runPromise(Scope.close(lease, Exit.void)),
    queue: piQueue(handle),
    async receipt(turnId) {
      return handle.inputReceipt ? Effect.runPromise(handle.inputReceipt(turnId)) : undefined;
    },
    async recover(inputs, paused) {
      await Effect.runPromise(handle.recover(inputs.map(nativeInput), paused));
    },
    async configure({ provider, modelId, options }) {
      const configuration = Schema.decodeUnknownSync(SessionChatConfiguration)({
        ...options,
        provider,
        modelId,
      });
      await Effect.runPromise(handle.applyConfiguration(configuration));
    },
    async history(cursor) {
      if (!handle.history) throw new Error("This conversation does not paginate history");
      const page = await Effect.runPromise(handle.history(cursor));
      return {
        messages: piMessages(page.parts),
        parts: page.parts,
        streaming: false,
        ...(page.cursor ? { cursor: page.cursor } : null),
        ...(page.newerCursor ? { newerCursor: page.newerCursor } : null),
      };
    },
    async fork(messageId, title) {
      const fork = await Effect.runPromise(handle.fork(messageId, title));
      return {
        nativeRef: fork.sessionId,
        location: fork.sessionFile,
        artifactPointers: fork.artifactPointers.map(piOptions),
      };
    },
    ...piActions(handle),
    ...(handle.nativeRef ? { nativeRef: handle.nativeRef } : null),
  };
}

export const currentPiOptions = Effect.fn("PiIntegration.currentOptions")(function* (
  native: CakeSessionRuntimes["Service"],
  sessionId: string,
  target?: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionDirectory">,
) {
  if (!native.currentOptions)
    return yield* new SessionRuntimeError({
      operation: "currentOptions",
      message: `Session ${sessionId} has not been assembled`,
    });
  return yield* native.currentOptions(sessionId, target);
});

/** Capture only configuration at registration. A scoped open is the first point
 * where regular Pi or Durable may acquire a runtime. The retained native turn
 * has its own lease and can outlive the pane or caller that admitted it. */
export const makePiIntegration = Effect.fn("PiIntegration.make")(function* (
  native: CakeSessionRuntimes["Service"],
) {
  const { sessionDirectory } = yield* ProjectSessionConfiguration;
  const models = yield* makePiModels(native);
  const descriptor = {
    id: "pi",
    name: "Pi",
    capabilities: {
      tools: true,
      steer: true,
      queue: true,
      fork: true,
      readOnlyFork: true,
      attachments: true,
      configure: true,
      receipts: true,
      recover: true,
    },
    history: makePiHistory(native, sessionDirectory),
    models,
  };
  return {
    ...descriptor,
    async open(): Promise<IntegrationSession> {
      throw new Error("Pi requires a scoped session host");
    },
    forSession(options: CakeSessionRuntimeAcquireOptions, scope: Scope.Scope): CakeIntegration {
      return {
        ...descriptor,
        async open(request) {
          if (
            request.integrationId !== descriptor.id ||
            (options.runtime.sessionId !== undefined &&
              options.runtime.sessionId !== request.nativeRef)
          )
            throw new Error("Pi session binding mismatch");
          const lease = await Effect.runPromise(Scope.fork(scope));
          try {
            const handle = await Effect.runPromise(
              native
                .acquire({
                  ...options,
                  runtime: { ...options.runtime, integrationHost: request.host },
                })
                .pipe(Effect.provideService(Scope.Scope, lease)),
            );
            return piSession(handle, lease);
          } catch (error) {
            await Effect.runPromise(Scope.close(lease, Exit.void));
            throw error;
          }
        },
      };
    },
  };
});
