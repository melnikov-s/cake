import type { PiContextFork } from "../pi/context-fork";
import type { AssistantContext } from "../../contracts/cake-chats/assistant-context";
import { SESSION_ASSISTANT_ID } from "../../contracts/cake-chats/cake-chat-identity";
import type { SessionInspectionQuery } from "../../contracts/conversations/session-query-data";
import type { JsonValue } from "../../contracts/serialization/json-contract";

import { Context, Deferred, Effect, Layer, Queue, Stream } from "effect";
import type {
  TutorDiagnosticStart,
  TutorDiagnosticStatus,
  TutorLesson,
  TutorPdfChunk,
  TutorSelection,
  TutorState,
} from "../../contracts/tutor/tutor-state";
import type { CakeSessionRuntimeSetup } from "../pi/CakeSessionRuntimes";
import type {
  PiSessionPreview,
  PiSessionSummary,
} from "../../contracts/conversations/session-contract";
import type {
  CakeSessionRuntime,
  CakeSessionRuntimeOptions,
} from "../pi/runtime/cake-session-runtime";
import type { DurableCakeChatRuntime } from "./durable-chat-runtime";
import { DurableChatError } from "./durable-chat-data";
import {
  CAKE_CHAT_SESSION_ID,
  TUTOR_SESSION_ID,
  cakeChatSideChatParentId,
} from "../../contracts/cake-chats/cake-chat-identity";
import type { RequestInspection } from "./request-inspection";

import { durableChatDatabase } from "./durable-chat-location";
import { createRequestInspectionHistory } from "./request-inspection";
import type {
  RequestInspectionHistory,
  RequestInspectionPayload,
} from "../../contracts/conversations/request-inspection";

/** SDK construction and disk-reader boundary. CakeSessionRuntimes owns scoped leases. */
export class CakeChatDurable extends Context.Service<
  CakeChatDurable,
  {
    readonly assistantContext: (
      context: AssistantContext | null,
      connectionId: number,
    ) => Effect.Effect<void, DurableChatError>;
    readonly assistantContextSessionId: () => Effect.Effect<string | undefined, DurableChatError>;
    readonly releaseConnection: (connectionId: number) => Effect.Effect<void, DurableChatError>;
    readonly requestHistory: (sessionId?: string) => Effect.Effect<RequestInspectionHistory>;
    readonly requestPayload: (
      id: string,
      sessionId?: string,
    ) => Effect.Effect<RequestInspectionPayload, DurableChatError>;
    readonly clearRequestHistory: (sessionId?: string) => Effect.Effect<void>;
    readonly createRuntime: (
      options: CakeSessionRuntimeSetup,
    ) => Effect.Effect<CakeSessionRuntime, DurableChatError>;
    readonly selectTutor: (input: TutorSelection) => Effect.Effect<TutorState, DurableChatError>;
    readonly tutorDiagnosticStatus: (
      lesson: TutorLesson,
    ) => Effect.Effect<TutorDiagnosticStatus, DurableChatError>;
    readonly startTutorDiagnostic: (
      input: TutorDiagnosticStart,
    ) => Effect.Effect<boolean, DurableChatError>;
    readonly importTutorPdf: (
      directory: string,
      source: string,
      ownerSignal: AbortSignal,
    ) => Effect.Effect<TutorState, DurableChatError>;
    readonly readTutorPdfChunk: (
      directory: string,
      bookId: string,
      offset: number,
    ) => Effect.Effect<TutorPdfChunk, DurableChatError>;
    readonly observeTutor: () => Stream.Stream<TutorState, DurableChatError>;
    readonly taskContext: (
      parentSessionId: string,
      entryId?: string,
    ) => Effect.Effect<PiContextFork, DurableChatError>;
    readonly createSideChatRuntime: (
      options: CakeSessionRuntimeSetup,
    ) => Effect.Effect<CakeSessionRuntime, DurableChatError>;
    readonly transferQueuedToSideChat: (
      parentSessionId: string,
      sourceSessionId: string,
      targetSessionId: string,
      partId: string,
    ) => Effect.Effect<string, DurableChatError>;
    readonly forkSideChat: (
      parentSessionId: string,
      entryId?: string,
    ) => Effect.Effect<string, DurableChatError>;
    readonly inspectSideChatMessages: (
      directory: string,
      sessionId: string,
      query: SessionInspectionQuery,
    ) => Effect.Effect<JsonValue, DurableChatError>;
    readonly inspectSideChat: (
      sessionId: string,
    ) => Effect.Effect<PiSessionPreview | undefined, DurableChatError>;
    readonly catalogEntry: (
      directory: string,
      sessionId?: string,
    ) => Effect.Effect<PiSessionSummary | undefined, DurableChatError>;
    readonly inspect: (
      directory: string,
      sessionId: string,
    ) => Effect.Effect<PiSessionPreview, DurableChatError>;
  }
>()("cake/services/pi-durable/CakeChatDurable") {}

const operation = <A>(name: string, evaluate: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    try: evaluate,
    catch: (error) =>
      new DurableChatError({
        operation: name,
        message: error instanceof Error ? error.message : String(error),
      }),
  });

export const makeCakeChatDurableLive = (
  createRuntime: (
    options: CakeSessionRuntimeSetup,
    inspection: RequestInspection,
  ) => Promise<DurableCakeChatRuntime>,
  configureSideChatRuntime: (options: CakeSessionRuntimeSetup) => CakeSessionRuntimeOptions,
) =>
  Layer.sync(CakeChatDurable, () => {
    // References only: RcMap owns the runtimes. Forks must reuse their own parent's Harness.
    const live = new Map<string, DurableCakeChatRuntime>();
    let companionOwner: number | undefined;
    const ready = new Map<string, Deferred.Deferred<DurableCakeChatRuntime>>();
    const inspection = createRequestInspectionHistory();
    const readiness = Effect.fn("CakeChatDurable.readiness")(function* (sessionId: string) {
      let deferred = ready.get(sessionId);
      if (!deferred) {
        deferred = yield* Deferred.make<DurableCakeChatRuntime>();
        ready.set(sessionId, deferred);
      }
      return deferred;
    });
    const catalog = (directory: string, sessionId: string) => {
      const runtime = live.get(sessionId);
      return runtime?.sessionFile === durableChatDatabase(directory) ? runtime.catalog : undefined;
    };
    return CakeChatDurable.of({
      assistantContext: (context, connectionId) =>
        operation("assistantContext", async () => {
          const runtime = live.get(SESSION_ASSISTANT_ID);
          if (!runtime) throw new Error("Open the companion before changing its context");
          await runtime.assistantContext(context);
          companionOwner = context ? connectionId : undefined;
        }),
      assistantContextSessionId: () =>
        operation("assistantContextSessionId", async () =>
          live.get(SESSION_ASSISTANT_ID)?.assistantContextSessionId(),
        ),
      releaseConnection: (connectionId) =>
        operation("releaseConnection", async () => {
          if (companionOwner !== connectionId) return;
          companionOwner = undefined;
          await live.get(SESSION_ASSISTANT_ID)?.assistantContext(null);
        }),
      requestHistory: Effect.fn("CakeChatDurable.requestHistory")((sessionId) =>
        Effect.sync(() => inspection.list(sessionId)),
      ),
      requestPayload: (id, sessionId) =>
        operation("requestPayload", async () => {
          const payload = inspection.get(id, sessionId);
          if (!payload) throw new Error("Request was cleared or evicted from local history");
          return payload;
        }),
      clearRequestHistory: Effect.fn("CakeChatDurable.clearRequestHistory")((sessionId) =>
        Effect.sync(() => inspection.clear(sessionId)),
      ),
      createRuntime: Effect.fn("CakeChatDurable.createRuntime")(function* (options) {
        const sessionId = options.sessionId ?? CAKE_CHAT_SESSION_ID;
        const runtime = yield* operation("createRuntime", () => createRuntime(options, inspection));
        live.set(sessionId, runtime);
        yield* Deferred.succeed(yield* readiness(sessionId), runtime);
        const dispose = runtime.dispose.bind(runtime);
        return Object.assign(runtime, {
          async dispose() {
            if (live.get(sessionId) === runtime) {
              live.delete(sessionId);
              ready.delete(sessionId);
            }
            await dispose();
          },
        });
      }),
      selectTutor: (input) =>
        operation("selectTutor", async () => {
          const tutor = live.get(TUTOR_SESSION_ID)?.tutor;
          if (!tutor) throw new Error("Open Tutor before selecting a topic");
          return tutor.select(input);
        }),
      tutorDiagnosticStatus: (lesson) =>
        operation("tutorDiagnosticStatus", async () => {
          const tutor = live.get(TUTOR_SESSION_ID)?.tutor;
          if (!tutor) throw new Error("Open Tutor before checking a diagnostic");
          return tutor.diagnosticStatus(lesson);
        }),
      startTutorDiagnostic: (input) =>
        operation("startTutorDiagnostic", (signal) => {
          const tutor = live.get(TUTOR_SESSION_ID)?.tutor;
          if (!tutor) throw new Error("Open Tutor before starting a diagnostic");
          return tutor.startDiagnostic(input, signal);
        }),
      importTutorPdf: (directory, source, ownerSignal) =>
        operation("importTutorPdf", (signal) => {
          const tutor = live.get(TUTOR_SESSION_ID)?.tutor;
          if (!tutor) throw new Error("Open Tutor before importing a PDF");
          return tutor.importPdf(directory, source, AbortSignal.any([signal, ownerSignal]));
        }),
      readTutorPdfChunk: (directory, bookId, offset) =>
        operation("readTutorPdfChunk", async () => {
          const tutor = live.get(TUTOR_SESSION_ID)?.tutor;
          if (!tutor) throw new Error("Open Tutor before viewing a PDF");
          return tutor.readPdfChunk(directory, bookId, offset);
        }),
      observeTutor: () =>
        Stream.callback<TutorState, DurableChatError>(
          (queue) =>
            Effect.acquireRelease(
              operation("observeTutor", async () => {
                const tutor = live.get(TUTOR_SESSION_ID)?.tutor;
                if (!tutor) throw new Error("Open Tutor before observing learning state");
                return tutor.subscribe((state) => {
                  Queue.offerUnsafe(queue, state);
                });
              }),
              (unsubscribe) => Effect.sync(unsubscribe),
            ),
          { bufferSize: 1, strategy: "sliding" },
        ),
      taskContext: (parentSessionId, entryId) =>
        operation("taskContext", async () => {
          const runtime = live.get(parentSessionId);
          if (!runtime?.sideChats) throw new Error("This conversation cannot be forked as a task");
          return runtime.sideChats.taskContext(entryId);
        }),
      createSideChatRuntime: Effect.fn("CakeChatDurable.createSideChatRuntime")(
        function* (options) {
          const parent = cakeChatSideChatParentId(options.sessionId);
          if (!parent)
            return yield* new DurableChatError({
              operation: "createSideChatRuntime",
              message: "Invalid Cake Chat side-chat address",
            });
          const runtime =
            live.get(parent) ??
            (yield* Deferred.await(yield* readiness(parent)).pipe(
              Effect.timeout("30 seconds"),
              Effect.mapError(
                () =>
                  new DurableChatError({
                    operation: "createSideChatRuntime",
                    message: "Open the parent chat to continue its side chats",
                  }),
              ),
            ));
          return yield* operation(
            "createSideChatRuntime",
            () =>
              runtime.sideChats?.open(configureSideChatRuntime(options)) ??
              Promise.reject(new Error("Side chats are unavailable")),
          );
        },
      ),
      transferQueuedToSideChat: (parentSessionId, sourceSessionId, targetSessionId, partId) =>
        operation("transferQueuedToSideChat", async () => {
          const runtime = live.get(parentSessionId);
          if (!runtime?.sideChats) throw new Error("Side chats are unavailable");
          return runtime.sideChats.transferQueued(sourceSessionId, targetSessionId, partId);
        }),
      forkSideChat: (parentSessionId, entryId) =>
        operation("forkSideChat", async () => {
          const runtime = live.get(parentSessionId);
          if (!runtime?.sideChats) throw new Error("Side chats are unavailable");
          return runtime.sideChats.fork(entryId);
        }),
      inspectSideChatMessages: (directory, sessionId, query) =>
        operation("inspectSideChatMessages", async () => {
          const parent = cakeChatSideChatParentId(sessionId);
          if (!parent) throw new Error("Invalid Side Chat ID");
          const runtime = live.get(parent);
          return runtime?.sessionFile === durableChatDatabase(directory) && runtime.sideChats
            ? runtime.sideChats.inspectMessages(sessionId, query)
            : (await import("./durable-side-chat-messages")).readDurableSideChatMessages(
                directory,
                sessionId,
                query,
              );
        }),
      inspectSideChat: (sessionId) =>
        operation("inspectSideChat", async () => {
          const parent = cakeChatSideChatParentId(sessionId);
          return parent ? live.get(parent)?.sideChats?.preview(sessionId) : undefined;
        }),
      catalogEntry: (directory, sessionId = CAKE_CHAT_SESSION_ID) =>
        operation(
          "catalogEntry",
          async () =>
            catalog(directory, sessionId)?.summary() ??
            (await import("./durable-chat-catalog")).readDurableChatSummary(directory, sessionId),
        ),
      inspect: (directory, sessionId) =>
        operation("inspect", async () => {
          const preview = await (catalog(directory, sessionId)?.preview() ??
            (await import("./durable-chat-catalog")).readDurableChatPreview(directory, sessionId));
          if (!preview) throw new Error("This chat has not started yet");
          return preview;
        }),
    });
  });
