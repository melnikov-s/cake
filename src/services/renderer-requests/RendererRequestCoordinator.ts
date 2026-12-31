import type { WidgetCaptureViewport } from "../../contracts/widgets/widget-capture-viewport";
import { WindowCloseAnswer } from "../../contracts/desktop/window-close-answer";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
  type Stream,
} from "effect";
import { browserRequestTimeoutMs } from "../../contracts/browser/browser-deadlines";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import type { AgentActionNotice } from "../../contracts/application/agent-action-notice";
import {
  WindowControlResponse,
  type WindowControlRequest,
} from "../../contracts/application/window-control";
import {
  SettingsHelperCallResult,
  type SettingsHelperCall,
} from "../../contracts/application/settings-helper";
import type { CakeChatControlRequest } from "../../contracts/cake-chats/cake-chat-data";
import type { ProjectSessionControlInvocation } from "../../contracts/project-sessions/project-session-data";
import {
  validateInterviewResponse,
  type InterviewRecord,
  type InterviewResponse,
} from "../../contracts/interviews/interview";
import {
  cakeRpcPayloadSchemas,
  type CakeEvent,
} from "../../contracts/application/cake-rpc-contract";
import { isAppearanceControl } from "../../contracts/application/cake-settings-schema";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { ClientConnections } from "../clients/ClientConnections";
import { ClientEvents } from "../clients/ClientEvents";
import { DesktopChatStorage } from "../storage/DesktopChatStorage";
import { RenderedWidgetCaptureError } from "../../contracts/widgets/rendered-widget-capture-errors";
import { type RenderedWidgetCaptureResult } from "../widgets/RenderedWidgetCapture";
import { WidgetViewToolResult, type WidgetViewToolCall } from "../../contracts/widgets/widget-view";
import type { CompiledInlineWidget } from "../../contracts/widgets/inline-widget-contract";
import { coordinatorError, RendererRequestCoordinatorError } from "./RendererRequestError";
import {
  makeRendererPendingRequests,
  type PendingRequest,
  type SessionTarget,
} from "./RendererPendingRequests";

interface RendererUiRequest {
  readonly kind: "confirm" | "text" | "secret" | "select" | "manual_code" | "editor";
  readonly title: string;
  readonly message: string;
  readonly placeholder?: string;
  readonly initialValue?: string;
  readonly multiline?: boolean;
  readonly options?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly signal?: AbortSignal;
  readonly timeout?: number;
}

type UiResponse = (typeof cakeRpcPayloadSchemas)["respond-ui"]["Type"];

/** A view answers from its live state. Longer work belongs in the backend logic. */
const viewToolTimeoutMs = 20_000;

export interface RendererRequestCoordinatorService {
  /** Current presentation binding only; never creates or acquires a session. */
  readonly connectionForSession: (sessionId: string) => Effect.Effect<number | undefined>;
  readonly requestWindowControl: (
    connectionId: number,
    invocation: WindowControlRequest["invocation"],
    source?: WindowControlRequest["source"],
  ) => Effect.Effect<WindowControlResponse, RendererRequestCoordinatorError>;
  readonly respondWindowControl: (
    connectionId: number,
    controlRequestId: string,
    result: WindowControlResponse,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  /** Runs one tool of the settings helper in the window that asked, of any kind. */
  readonly requestSettingsHelperCall: (
    connectionId: number,
    askId: string,
    call: SettingsHelperCall,
  ) => Effect.Effect<SettingsHelperCallResult, RendererRequestCoordinatorError>;
  readonly respondSettingsHelperCall: (
    connectionId: number,
    callId: string,
    result: SettingsHelperCallResult,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  /** Runs one tool of an open widget view in the window that shows it, of any kind. */
  readonly requestViewTool: (
    connectionId: number,
    call: Omit<WidgetViewToolCall, "callId">,
  ) => Effect.Effect<WidgetViewToolResult, RendererRequestCoordinatorError>;
  readonly respondViewTool: (
    connectionId: number,
    callId: string,
    result: WidgetViewToolResult,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  /** Asks the page to save before its window closes (`closing`) or Cake quits. */
  readonly requestWindowStateFlush: (
    connectionId: number,
    closing: boolean,
  ) => Effect.Effect<Omit<WindowCloseAnswer, "error">, RendererRequestCoordinatorError>;
  readonly respondWindowStateFlush: (
    connectionId: number,
    requestId: string,
    answer: WindowCloseAnswer,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  /** Best-effort presentation only; never creates a pending request or controls admission. */
  readonly presentAgentAction: (notice: AgentActionNotice) => Effect.Effect<void>;
  /** Live user-response waits only, without reading Pi or creating requests. */
  readonly pendingUserInputs: () => Effect.Effect<
    ReadonlyArray<{
      readonly sessionId: string;
      readonly reason: string;
    }>
  >;
  /** Emits once subscribed, then whenever `pendingUserInputs` may differ. */
  readonly pendingUserInputChanges: () => Stream.Stream<void>;
  readonly registerProjectSession: (
    sessionId: string,
    workingDirectory: string,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  readonly bind: (
    target: SessionTarget,
    connectionId: number,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  /** Remembers which connection a person's message came from, by the ID of its turn. */
  readonly recordSender: (turnId: string, connectionId: number) => Effect.Effect<void>;
  readonly requestUi: (
    sessionId: string,
    request: RendererUiRequest,
  ) => Effect.Effect<string | undefined, RendererRequestCoordinatorError>;
  readonly requestUiForTarget: (
    target: SessionTarget,
    request: RendererUiRequest,
  ) => Effect.Effect<string | undefined, RendererRequestCoordinatorError>;
  readonly requestUiForConnection: (
    connectionId: number,
    requestScopeId: string,
    request: RendererUiRequest,
  ) => Effect.Effect<string | undefined, RendererRequestCoordinatorError>;
  readonly requestInterview: (
    sessionId: string,
    record: InterviewRecord,
    signal: AbortSignal,
  ) => Effect.Effect<JsonValue | undefined, RendererRequestCoordinatorError>;
  readonly requestProjectControl: (
    sessionId: string,
    invocation: ProjectSessionControlInvocation,
    signal: AbortSignal,
    /** What the calling session is answering. Appearance goes to the device that sent it. */
    turnIds?: readonly string[],
    origin?: "project-session" | "discussion-session",
  ) => Effect.Effect<JsonValue, RendererRequestCoordinatorError>;
  readonly requestCakeChatControl: (
    sessionId: string,
    invocation: { readonly name: string; readonly arguments: JsonValue },
    signal: AbortSignal,
    turnIds?: readonly string[],
  ) => Effect.Effect<JsonValue, RendererRequestCoordinatorError>;
  readonly requireDesktopRecipient: (
    sessionId: string,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  readonly setPreviewBridge: (bridge: {
    acquire(
      connectionId: number,
      sessionId: string,
      port: number,
    ): Effect.Effect<{ port: number; endpoint: string; secret: string }, { message: string }>;
    releaseSession(sessionId: string): Effect.Effect<void>;
    releaseConnection(connectionId: number): Effect.Effect<void>;
  }) => Effect.Effect<void>;
  readonly acquirePreview: (
    connectionId: number,
    sessionId: string,
    port: number,
  ) => Effect.Effect<
    { port: number; endpoint: string; secret: string },
    RendererRequestCoordinatorError
  >;
  readonly requireDesktopConnection: (
    sessionId: string,
    connectionId: number,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  readonly requestBrowserNative: (
    sessionId: string,
    request: Omit<
      Extract<CakeEvent, { readonly type: "browser-native-requested" }>,
      "type" | "requestId" | "sessionId"
    >,
    signal: AbortSignal,
  ) => Effect.Effect<JsonValue, RendererRequestCoordinatorError>;
  readonly hasPendingBrowserScreenshot: (
    requestId: string,
    sessionId: string,
  ) => Effect.Effect<boolean>;
  readonly respondBrowserNative: (
    connectionId: number,
    sessionId: string,
    requestId: string,
    result: (typeof cakeRpcPayloadSchemas)["respond-browser-native"]["Type"]["result"],
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  readonly requestWidgetCapture: (
    sessionId: string,
    widget: CompiledInlineWidget,
    signal: AbortSignal,
    initialState?: JsonValue,
    viewport?: WidgetCaptureViewport,
  ) => Effect.Effect<RenderedWidgetCaptureResult, RenderedWidgetCaptureError>;
  readonly hasPendingWidgetCapture: (
    requestId: string,
    sessionId: string,
  ) => Effect.Effect<boolean>;
  readonly respondWidgetCapture: (
    connectionId: number,
    sessionId: string,
    requestId: string,
    result:
      | {
          readonly ok: true;
          readonly pngBase64: string;
          readonly diagnostics: ReadonlyArray<string>;
        }
      | {
          readonly ok: false;
          readonly kind: RenderedWidgetCaptureError["kind"];
          readonly message: string;
        },
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  readonly cakeChatControlSnapshots: (
    connectionId?: number,
  ) => Stream.Stream<ReadonlyArray<CakeChatControlRequest>>;
  readonly respondUi: (
    connectionId: number,
    sessionId: string,
    response: UiResponse,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  readonly respondInterview: (
    connectionId: number,
    sessionId: string,
    response: InterviewResponse,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  readonly respondProjectControl: (
    connectionId: number,
    sessionId: string,
    controlRequestId: string,
    result: JsonValue,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  readonly respondCakeChatControl: (
    connectionId: number,
    controlRequestId: string,
    result: JsonValue,
  ) => Effect.Effect<void, RendererRequestCoordinatorError>;
  readonly releaseSession: (target: SessionTarget) => Effect.Effect<void>;
  readonly releaseWorkingDirectory: (workingDirectory: string) => Effect.Effect<void>;
  readonly releaseConnection: (connectionId: number) => Effect.Effect<void>;
}

export class RendererRequestCoordinator extends Context.Service<
  RendererRequestCoordinator,
  RendererRequestCoordinatorService
>()("cake/services/renderer-requests/RendererRequestCoordinator") {}

/** Enough for every chat that can still have an unfinished turn; older ones only add up. */
const MAX_DESKTOP_CHATS = 200;
const MAX_SENDERS = 2_000;

const targetKey = (target: SessionTarget) => `${target._tag}:${target.sessionId}`;
/** Permanent chats have their own binding; every other session has a Project Session's. */
const targetOf = (sessionId: string): SessionTarget => ({
  _tag: isCakeChatSessionId(sessionId) ? "CakeChatSession" : "ProjectSession",
  sessionId,
});

/** Process-scoped correlation and targeting for renderer-bound reverse requests. */
export const RendererRequestCoordinatorLive: Layer.Layer<
  RendererRequestCoordinator,
  never,
  ClientEvents | ClientConnections
> = Layer.effect(
  RendererRequestCoordinator,
  Effect.gen(function* () {
    const clientEvents = yield* ClientEvents;
    const connections = yield* ClientConnections;
    let previewBridge:
      | Parameters<RendererRequestCoordinatorService["setPreviewBridge"]>[0]
      | undefined;
    const bindings = new Map<string, number>();
    const projectWorkingDirectories = new Map<string, string>();
    const requests = yield* makeRendererPendingRequests(clientEvents);
    const {
      runTransition,
      removePending,
      complete,
      completeUnlocked,
      cancelMatching,
      cancelMatchingUnlocked,
      awaitPending,
      validateResponse,
    } = requests;

    const storage = yield* Effect.serviceOption(DesktopChatStorage);
    const loaded = Option.isNone(storage)
      ? []
      : yield* storage.value
          .load()
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                "Continued turns can't get their desktop back until its user sends a message",
                error,
              ).pipe(Effect.as([])),
            ),
          );
    /** Chats that this computer's own window controls, or did when it closed. Saved. */
    const desktopChats = new Set(loaded);
    /** Those from before the restart that have not got their desktop back yet. */
    const awaitingDesktop = new Set(loaded);
    const saving = yield* Semaphore.make(1);
    let saved = JSON.stringify(loaded);
    const saveDesktopChats = Effect.suspend(() => {
      const chats = [...desktopChats].slice(-MAX_DESKTOP_CHATS);
      const next = JSON.stringify(chats);
      if (Option.isNone(storage) || next === saved) return Effect.void;
      return storage.value.save(chats).pipe(
        Effect.tap(() => Effect.sync(() => (saved = next))),
        Effect.catch((error) =>
          Effect.logWarning("Could not save which chats this desktop controls", error),
        ),
      );
    }).pipe(saving.withPermit, Effect.uninterruptible);

    /** A restart does not take a chat from its desktop, also not if a browser came back first. */
    const boundConnection = (target: SessionTarget) => {
      const key = targetKey(target);
      const window = awaitingDesktop.has(key) ? connections.startupWindow() : undefined;
      if (window !== undefined) {
        awaitingDesktop.delete(key);
        bindings.set(key, window);
      }
      return bindings.get(key);
    };
    const unbind = (target: SessionTarget) => {
      const key = targetKey(target);
      const connectionId = boundConnection(target);
      bindings.delete(key);
      // Quitting closes the windows before the sessions. Then the chat keeps its desktop.
      if (connectionId !== undefined && connections.kind(connectionId) !== undefined)
        desktopChats.delete(key);
    };

    const requireBinding = (target: SessionTarget, desktopOnly = false) => {
      const connectionId = boundConnection(target);
      if (connectionId === undefined)
        throw coordinatorError(
          "request",
          desktopOnly
            ? `No eligible desktop controls ${target._tag} ${target.sessionId}. If Cake has just started, try again in a few seconds. Otherwise ask the user to send a message in this chat from the Cake desktop app, which connects it.`
            : `No renderer is associated with ${target._tag} ${target.sessionId}. If Cake has just started, try again in a few seconds. Otherwise ask the user to send a message in this chat, which connects it.`,
        );
      if (desktopOnly && connections.kind(connectionId) === "browser")
        throw coordinatorError(
          "request",
          "This operation requires a desktop renderer; it is unavailable in basic browser chat.",
        );
      return connectionId;
    };

    const senders = new Map<string, { readonly connectionId: number; readonly device: string }>();
    const recordSender = (turnId: string, connectionId: number) =>
      Effect.sync(() => {
        const device = connections.device(connectionId);
        // The sender's connection can end while its message is delivered.
        if (device === undefined) return;
        senders.delete(turnId);
        senders.set(turnId, { connectionId, device });
        for (const oldest of senders.keys()) {
          if (senders.size <= MAX_SENDERS) break;
          senders.delete(oldest);
        }
      });

    /** Appearance belongs to a device, so it never goes to the chat's window as other controls do:
     * the message can come from another device. */
    const requireSender = (turnIds: readonly string[]) => {
      const refuse = (reason: string) =>
        coordinatorError(
          "request",
          `Appearance belongs to the device that asks for it, and ${reason}. Nothing was read or changed. Ask the user to send the request again in this chat from the device it is for, or to use Settings > Appearance there.`,
        );
      const known = turnIds.map((turnId) => senders.get(turnId));
      const sender = known[0];
      if (!sender || known.includes(undefined))
        throw refuse("Cake can't tell which device this request came from");
      if (known.some((other) => other?.device !== sender.device))
        throw refuse("this turn answers messages from more than one device");
      const latest = known.findLast(
        (item) => item && connections.kind(item.connectionId) !== undefined,
      );
      const connectionId = latest?.connectionId ?? connections.onDevice(sender.device);
      if (connectionId === undefined)
        throw refuse("the device that sent this request is no longer connected");
      return connectionId;
    };

    const publishProjectEvent = (connectionId: number, event: CakeEvent) =>
      Effect.try({
        try: () => {
          if (!clientEvents.sendTo(connectionId, event))
            throw new Error(
              "Renderer connection has no active event subscription. If Cake has just started, its window may still be loading; try again in a few seconds.",
            );
        },
        catch: (cause) =>
          coordinatorError(
            "publishProjectEvent",
            cause instanceof Error ? cause.message : String(cause),
          ),
      });

    const registerProjectSession = Effect.fn("RendererRequestCoordinator.registerProjectSession")(
      function* (sessionId: string, workingDirectory: string) {
        const existing = projectWorkingDirectories.get(sessionId);
        if (existing !== undefined && existing !== workingDirectory)
          return yield* coordinatorError(
            "registerProjectSession",
            `Session ID collision detected: ${sessionId}`,
          );
        projectWorkingDirectories.set(sessionId, workingDirectory);
      },
    );

    const bind = Effect.fn("RendererRequestCoordinator.bind")(
      (target: SessionTarget, sender: number) =>
        runTransition(
          Effect.sync(() => {
            // Artifact windows can submit a turn, but only the workspace answers agent requests.
            const connectionId = connections.commandWindow(sender);
            // A message is still delivered after its sender's connection ended.
            if (connections.kind(connectionId) === undefined) return;
            const key = targetKey(target);
            const current = boundConnection(target);
            // Passive browser opens cannot steal a connected controller, whether desktop
            // or browser. A browser takes control after that recipient disconnects.
            // Pending requests retain the recipient captured at dispatch, even after a rebind.
            if (
              connections.kind(connectionId) === "browser" &&
              current !== undefined &&
              current !== connectionId
            ) {
              const ownerKind = connections.kind(current);
              if (
                ownerKind === "desktop" ||
                (target._tag === "ProjectSession" && ownerKind === "browser")
              )
                return;
            }
            bindings.set(key, connectionId);
            if (connections.kind(connectionId) === "desktop") awaitingDesktop.delete(key);
            if (awaitingDesktop.has(key)) return;
            desktopChats.delete(key);
            if (connections.nativeId(connectionId) !== undefined) desktopChats.add(key);
          }),
        ).pipe(Effect.andThen(saveDesktopChats)),
    );

    const requireDesktopRecipient = Effect.fn("RendererRequestCoordinator.requireDesktopRecipient")(
      (sessionId: string) =>
        Effect.try({
          try: () => {
            requireBinding(targetOf(sessionId), true);
          },
          catch: (cause) =>
            cause instanceof RendererRequestCoordinatorError
              ? cause
              : coordinatorError("requireDesktopRecipient", String(cause)),
        }),
    );

    const acquirePreview = Effect.fn("RendererRequestCoordinator.acquirePreview")(function* (
      connectionId: number,
      sessionId: string,
      port: number,
    ) {
      yield* requireDesktopConnection(sessionId, connectionId);
      if (!previewBridge)
        return yield* coordinatorError("acquirePreview", "Preview forwarding is unavailable");
      return yield* previewBridge
        .acquire(connectionId, sessionId, port)
        .pipe(Effect.mapError((error) => coordinatorError("acquirePreview", error.message)));
    });

    const requireDesktopConnection = Effect.fn(
      "RendererRequestCoordinator.requireDesktopConnection",
    )((sessionId: string, connectionId: number) =>
      Effect.try({
        try: () => {
          if (requireBinding(targetOf(sessionId), true) !== connectionId)
            throw coordinatorError(
              "requireDesktopConnection",
              "Desktop renderer does not own this Project Session",
            );
        },
        catch: (cause) =>
          cause instanceof RendererRequestCoordinatorError
            ? cause
            : coordinatorError("requireDesktopConnection", String(cause)),
      }),
    );

    const requestBrowserNative = Effect.fn("RendererRequestCoordinator.requestBrowserNative")(
      function* (
        sessionId: string,
        request: Parameters<RendererRequestCoordinator["Service"]["requestBrowserNative"]>[1],
        signal: AbortSignal,
      ) {
        if (signal.aborted)
          return yield* coordinatorError("requestBrowserNative", "Browser request cancelled");
        const connectionId = yield* Effect.try({
          try: () => requireBinding(targetOf(sessionId), true),
          catch: (cause) =>
            cause instanceof RendererRequestCoordinatorError
              ? cause
              : coordinatorError("requestBrowserNative", String(cause)),
        });
        const requestId = crypto.randomUUID();
        const completion = yield* Deferred.make<JsonValue | undefined>();
        const entry: PendingRequest = {
          _tag: "BrowserNative",
          method: request.method,
          sessionId,
          connectionId,
          completion,
        };
        requests.add(requestId, entry);
        yield* publishProjectEvent(connectionId, {
          type: "browser-native-requested",
          requestId,
          sessionId,
          ...request,
        }).pipe(Effect.tapError(() => Effect.sync(() => requests.discard(requestId))));
        const started = yield* Clock.currentTimeMillis;
        const timeoutMs = browserRequestTimeoutMs(request);
        const value = yield* awaitPending(requestId, entry, signal, timeoutMs);
        if (signal.aborted)
          return yield* coordinatorError("requestBrowserNative", "Browser request cancelled");
        if (value === undefined)
          return yield* coordinatorError(
            "requestBrowserNative",
            `Desktop browser ${request.method ?? request.operation} timed out after ${(yield* Clock.currentTimeMillis) - started}ms (deadline ${timeoutMs}ms); outcome unknown, do not automatically retry`,
          );
        return value;
      },
    );

    const respondBrowserNative = Effect.fn("RendererRequestCoordinator.respondBrowserNative")(
      (
        connectionId: number,
        sessionId: string,
        requestId: string,
        result: Parameters<RendererRequestCoordinator["Service"]["respondBrowserNative"]>[3],
      ) =>
        runTransition(
          Effect.gen(function* () {
            const request = validateResponse(
              "respondBrowserNative",
              requestId,
              "BrowserNative",
              connectionId,
              sessionId,
            );
            if (!request)
              return yield* coordinatorError(
                "respondBrowserNative",
                "Browser request is no longer pending",
              );
            yield* completeUnlocked(requestId, result);
          }),
        ),
    );

    const requestWidgetCapture = Effect.fn("RendererRequestCoordinator.requestWidgetCapture")(
      function* (
        sessionId: string,
        widget: CompiledInlineWidget,
        signal: AbortSignal,
        initialState?: JsonValue,
        viewport?: WidgetCaptureViewport,
      ) {
        const fail = (message: string) =>
          new RenderedWidgetCaptureError({ kind: "infrastructure", message });
        if (signal.aborted)
          return yield* new RenderedWidgetCaptureError({
            kind: "cancelled",
            message: "Widget review was cancelled",
          });
        const connectionId = yield* Effect.try({
          try: () => requireBinding(targetOf(sessionId), true),
          catch: (cause) => fail(cause instanceof Error ? cause.message : String(cause)),
        });
        const requestId = crypto.randomUUID();
        const completion = yield* Deferred.make<JsonValue | undefined>();
        const entry: PendingRequest = {
          _tag: "WidgetCapture",
          sessionId,
          connectionId,
          completion,
        };
        requests.add(requestId, entry);
        yield* publishProjectEvent(connectionId, {
          type: "widget-capture-requested",
          requestId,
          sessionId,
          widget,
          initialState,
          ...(viewport ? { viewport } : null),
        }).pipe(
          Effect.tapError(() => Effect.sync(() => requests.discard(requestId))),
          Effect.mapError((cause) => fail(cause.message)),
        );
        const value = yield* awaitPending(requestId, entry, signal, 25_000);
        if (signal.aborted)
          return yield* new RenderedWidgetCaptureError({
            kind: "cancelled",
            message: "Widget review was cancelled",
          });
        if (value === undefined) return yield* fail("Desktop widget capture timed out");
        const decoded = yield* Schema.decodeUnknownEffect(
          cakeRpcPayloadSchemas["respond-widget-capture"],
        )({ requestId, sessionId, result: value }).pipe(
          Effect.mapError(() => fail("Invalid desktop capture response")),
        );
        if (!decoded.result.ok) {
          return yield* new RenderedWidgetCaptureError({
            kind: decoded.result.kind,
            message: decoded.result.message,
          });
        }
        return { pngBase64: decoded.result.pngBase64, diagnostics: decoded.result.diagnostics };
      },
    );

    const respondWidgetCapture = Effect.fn("RendererRequestCoordinator.respondWidgetCapture")(
      (
        connectionId: number,
        sessionId: string,
        requestId: string,
        result:
          | {
              readonly ok: true;
              readonly pngBase64: string;
              readonly diagnostics: ReadonlyArray<string>;
            }
          | {
              readonly ok: false;
              readonly kind: RenderedWidgetCaptureError["kind"];
              readonly message: string;
            },
      ) =>
        runTransition(
          Effect.gen(function* () {
            const request = validateResponse(
              "respondWidgetCapture",
              requestId,
              "WidgetCapture",
              connectionId,
              sessionId,
            );
            if (!request) return;
            yield* completeUnlocked(
              requestId,
              result.ok
                ? { ok: true, pngBase64: result.pngBase64, diagnostics: [...result.diagnostics] }
                : { ok: false, kind: result.kind, message: result.message },
            );
          }),
        ),
    );

    const requestUiForConnection = Effect.fn("RendererRequestCoordinator.requestUiForConnection")(
      function* (
        connectionId: number,
        requestScopeId: string,
        request: RendererUiRequest,
        targetKind?: SessionTarget["_tag"],
      ) {
        if (request.signal?.aborted) return undefined;
        const operationId = crypto.randomUUID();
        const uiRequestId = crypto.randomUUID();
        const completion = yield* Deferred.make<JsonValue | undefined>();
        const entry: PendingRequest = {
          _tag: "Ui",
          targetKind,
          title: request.title,
          signal: request.signal,
          sessionId: requestScopeId,
          connectionId,
          operationId,
          completion,
        };
        requests.add(uiRequestId, entry);
        const event: Extract<CakeEvent, { type: "ui-request" }> = {
          type: "ui-request",
          requestId: operationId,
          uiRequestId,
          sessionId: requestScopeId,
          kind: request.kind,
          title: request.title,
          message: request.message,
          placeholder: request.placeholder,
          initialValue: request.initialValue,
          multiline: request.multiline,
          options: request.options,
        };
        yield* publishProjectEvent(connectionId, event).pipe(
          Effect.tapError(() => Effect.sync(() => requests.discard(uiRequestId))),
        );
        const result = yield* awaitPending(uiRequestId, entry, request.signal, request.timeout);
        return yield* Schema.decodeUnknownEffect(Schema.UndefinedOr(Schema.String))(result).pipe(
          Effect.mapError((cause) => coordinatorError("requestUiForConnection", String(cause))),
        );
      },
    );

    const requestUiForTarget = Effect.fn("RendererRequestCoordinator.requestUiForTarget")(
      function* (target: SessionTarget, request: RendererUiRequest) {
        const connectionId = yield* Effect.try({
          try: () => requireBinding(target),
          catch: (cause) =>
            cause instanceof RendererRequestCoordinatorError
              ? cause
              : coordinatorError("requestUi", String(cause)),
        });
        return yield* requestUiForConnection(connectionId, target.sessionId, request, target._tag);
      },
    );
    const requestUi = Effect.fn("RendererRequestCoordinator.requestUi")(
      (sessionId: string, request: RendererUiRequest) =>
        requestUiForTarget({ _tag: "ProjectSession", sessionId }, request),
    );

    const requestInterview = Effect.fn("RendererRequestCoordinator.requestInterview")(function* (
      sessionId: string,
      record: InterviewRecord,
      signal: AbortSignal,
    ) {
      if (signal.aborted) return undefined;
      if (record.sessionId !== sessionId)
        return yield* coordinatorError("requestInterview", "Interview session does not match");
      const connectionId = yield* Effect.try({
        try: () => requireBinding({ _tag: "ProjectSession", sessionId }),
        catch: (cause) =>
          cause instanceof RendererRequestCoordinatorError
            ? cause
            : coordinatorError("requestInterview", String(cause)),
      });
      const operationId = crypto.randomUUID();
      const interviewRequestId = crypto.randomUUID();
      const completion = yield* Deferred.make<JsonValue | undefined>();
      const entry: PendingRequest = {
        _tag: "Interview",
        record,
        sessionId,
        connectionId,
        operationId,
        completion,
      };
      requests.add(interviewRequestId, entry);
      yield* publishProjectEvent(connectionId, {
        type: "interview-requested",
        requestId: operationId,
        interviewRequestId,
        record,
      }).pipe(Effect.tapError(() => Effect.sync(() => requests.discard(interviewRequestId))));
      return yield* awaitPending(interviewRequestId, entry, signal).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            clientEvents.sendTo(connectionId, {
              type: "interview-closed",
              sessionId,
              interviewId: record.id,
              interviewRequestId,
            });
          }),
        ),
      );
    });

    const requestWindowControl = Effect.fn("RendererRequestCoordinator.requestWindowControl")(
      function* (
        callingConnectionId: number,
        invocation: WindowControlRequest["invocation"],
        source?: WindowControlRequest["source"],
      ) {
        const connectionId = connections.commandWindow(callingConnectionId);
        if (connections.kind(connectionId) !== "desktop")
          return yield* coordinatorError(
            "requestWindowControl",
            "This operation requires a connected desktop renderer.",
          );
        const controlRequestId = crypto.randomUUID();
        const completion = yield* Deferred.make<JsonValue | undefined>();
        const entry: PendingRequest = { _tag: "WindowControl", connectionId, completion };
        requests.add(controlRequestId, entry);
        yield* publishProjectEvent(connectionId, {
          type: "window-control-requested",
          controlRequestId,
          invocation,
          ...(source === undefined ? null : { source }),
        }).pipe(Effect.tapError(() => Effect.sync(() => requests.discard(controlRequestId))));
        return yield* Schema.decodeUnknownEffect(WindowControlResponse)(
          yield* awaitPending(controlRequestId, entry),
        ).pipe(Effect.mapError((cause) => coordinatorError("requestWindowControl", cause.message)));
      },
    );

    const respondWindowControl = Effect.fn("RendererRequestCoordinator.respondWindowControl")(
      function* (connectionId: number, controlRequestId: string, result: WindowControlResponse) {
        const request = yield* Effect.try({
          try: () =>
            validateResponse(
              "respondWindowControl",
              controlRequestId,
              "WindowControl",
              connectionId,
            ),
          catch: (cause) =>
            cause instanceof RendererRequestCoordinatorError
              ? cause
              : coordinatorError("respondWindowControl", String(cause)),
        });
        if (request) yield* complete(controlRequestId, result);
      },
    );

    const requestSettingsHelperCall = Effect.fn(
      "RendererRequestCoordinator.requestSettingsHelperCall",
    )(function* (connectionId: number, askId: string, call: SettingsHelperCall) {
      const callId = crypto.randomUUID();
      const completion = yield* Deferred.make<JsonValue | undefined>();
      const entry: PendingRequest = { _tag: "SettingsHelper", connectionId, completion };
      requests.add(callId, entry);
      yield* publishProjectEvent(connectionId, {
        type: "settings-helper-call-requested",
        callId,
        askId,
        call,
      }).pipe(Effect.tapError(() => Effect.sync(() => requests.discard(callId))));
      return yield* Schema.decodeUnknownEffect(SettingsHelperCallResult)(
        yield* awaitPending(callId, entry),
      ).pipe(
        Effect.mapError((cause) => coordinatorError("requestSettingsHelperCall", cause.message)),
      );
    });

    const respondSettingsHelperCall = Effect.fn(
      "RendererRequestCoordinator.respondSettingsHelperCall",
    )(function* (connectionId: number, callId: string, result: SettingsHelperCallResult) {
      const request = yield* Effect.try({
        try: () =>
          validateResponse("respondSettingsHelperCall", callId, "SettingsHelper", connectionId),
        catch: (cause) =>
          cause instanceof RendererRequestCoordinatorError
            ? cause
            : coordinatorError("respondSettingsHelperCall", String(cause)),
      });
      if (request) yield* complete(callId, { ...result });
    });

    const requestViewTool = Effect.fn("RendererRequestCoordinator.requestViewTool")(function* (
      connectionId: number,
      call: Omit<WidgetViewToolCall, "callId">,
    ) {
      const callId = crypto.randomUUID();
      const completion = yield* Deferred.make<JsonValue | undefined>();
      const entry: PendingRequest = { _tag: "ViewTool", connectionId, completion };
      requests.add(callId, entry);
      yield* publishProjectEvent(connectionId, {
        type: "widget-view-tool-requested",
        callId,
        ...call,
      }).pipe(Effect.tapError(() => Effect.sync(() => requests.discard(callId))));
      const result = yield* awaitPending(callId, entry, undefined, viewToolTimeoutMs);
      if (result === undefined)
        return yield* coordinatorError(
          "requestViewTool",
          `The view did not answer ${call.name} within ${viewToolTimeoutMs / 1_000} seconds. It may still run it.`,
        );
      return yield* Schema.decodeUnknownEffect(WidgetViewToolResult)(result).pipe(
        Effect.mapError((cause) => coordinatorError("requestViewTool", cause.message)),
      );
    });

    const respondViewTool = Effect.fn("RendererRequestCoordinator.respondViewTool")(function* (
      connectionId: number,
      callId: string,
      result: WidgetViewToolResult,
    ) {
      const request = yield* Effect.try({
        try: () => validateResponse("respondViewTool", callId, "ViewTool", connectionId),
        catch: (cause) =>
          cause instanceof RendererRequestCoordinatorError
            ? cause
            : coordinatorError("respondViewTool", String(cause)),
      });
      if (request) yield* complete(callId, { ...result });
    });

    const requestProjectControl = Effect.fn("RendererRequestCoordinator.requestProjectControl")(
      function* (
        sessionId: string,
        invocation: ProjectSessionControlInvocation,
        signal: AbortSignal,
        turnIds: readonly string[] = [],
        origin: "project-session" | "discussion-session" = "project-session",
      ) {
        if (signal.aborted) return { ok: false, error: "The request was cancelled." };
        const connectionId = yield* Effect.try({
          try: () =>
            invocation._tag === "InvokeAppControl" &&
            isAppearanceControl(invocation.command, invocation.input)
              ? requireSender(turnIds)
              : requireBinding({ _tag: "ProjectSession", sessionId }, true),
          catch: (cause) =>
            cause instanceof RendererRequestCoordinatorError
              ? cause
              : coordinatorError("requestProjectControl", String(cause)),
        });
        const controlRequestId = crypto.randomUUID();
        const completion = yield* Deferred.make<JsonValue | undefined>();
        const entry: PendingRequest = {
          _tag: "ProjectControl",
          origin,
          sessionId,
          connectionId,
          completion,
        };
        requests.add(controlRequestId, entry);
        const event: CakeEvent & { readonly type: "project-session-control-requested" } = {
          type: "project-session-control-requested",
          sessionId,
          controlRequestId,
          invocation,
        };
        yield* publishProjectEvent(connectionId, event).pipe(
          Effect.tapError(() => Effect.sync(() => requests.discard(controlRequestId))),
        );
        return (
          (yield* awaitPending(controlRequestId, entry, signal)) ?? {
            ok: false,
            error: "The request was cancelled.",
          }
        );
      },
    );

    const requestCakeChatControl = Effect.fn("RendererRequestCoordinator.requestCakeChatControl")(
      function* (
        sessionId: string,
        invocation: { readonly name: string; readonly arguments: JsonValue },
        signal: AbortSignal,
        turnIds: readonly string[] = [],
      ) {
        const appearance = isAppearanceControl(invocation.name, invocation.arguments);
        if (signal.aborted)
          return {
            ok: false,
            command: invocation.name,
            error: "The Cake Chat request was cancelled.",
          };
        const connectionId = yield* Effect.try({
          try: () =>
            appearance
              ? requireSender(turnIds)
              : requireBinding({ _tag: "CakeChatSession", sessionId }, true),
          catch: (cause) =>
            cause instanceof RendererRequestCoordinatorError
              ? cause
              : coordinatorError("requestCakeChatControl", String(cause)),
        });
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const controlRequestId = crypto.randomUUID();
            const completion = yield* Deferred.make<JsonValue | undefined>();
            const entry: PendingRequest = {
              _tag: "CakeChatControl",
              sessionId,
              connectionId,
              name: invocation.name,
              invocation,
              completion,
            };
            const registered = yield* runTransition(
              Effect.gen(function* () {
                if (
                  appearance
                    ? connections.kind(connectionId) === undefined
                    : bindings.get(targetKey({ _tag: "CakeChatSession", sessionId })) !==
                      connectionId
                )
                  return false;
                yield* requests.registerCakeChatControl(controlRequestId, entry);
                return true;
              }),
            );
            if (!registered)
              return {
                ok: false,
                command: invocation.name,
                error: "Cake Chat stopped.",
              };
            return (
              (yield* restore(awaitPending(controlRequestId, entry, signal))) ?? {
                ok: false,
                command: invocation.name,
                error: "The Cake Chat request was cancelled.",
              }
            );
          }),
        );
      },
    );

    const respondUi = Effect.fn("RendererRequestCoordinator.respondUi")(function* (
      connectionId: number,
      sessionId: string,
      response: UiResponse,
    ) {
      const request = yield* Effect.try({
        try: () =>
          validateResponse("respondUi", response.uiRequestId, "Ui", connectionId, sessionId),
        catch: (cause) =>
          cause instanceof RendererRequestCoordinatorError
            ? cause
            : coordinatorError("respondUi", String(cause)),
      });
      if (request?._tag === "Ui" && request.operationId !== response.requestId)
        return yield* coordinatorError("respondUi", "The response correlation ID does not match");
      if (request)
        yield* complete(
          response.uiRequestId,
          response.cancelled || (request._tag === "Ui" && request.signal?.aborted)
            ? undefined
            : response.value,
        );
    });

    const respondInterview = Effect.fn("RendererRequestCoordinator.respondInterview")(function* (
      connectionId: number,
      sessionId: string,
      response: InterviewResponse,
    ) {
      const request = yield* Effect.try({
        try: () =>
          validateResponse(
            "respondInterview",
            response.interviewRequestId,
            "Interview",
            connectionId,
            sessionId,
          ),
        catch: (cause) =>
          cause instanceof RendererRequestCoordinatorError
            ? cause
            : coordinatorError("respondInterview", String(cause)),
      });
      if (request?._tag !== "Interview")
        return yield* coordinatorError(
          "respondInterview",
          "This interview is no longer waiting for a response",
        );
      if (request.operationId !== response.requestId)
        return yield* coordinatorError(
          "respondInterview",
          "The response correlation ID does not match",
        );
      const value = response.cancelled
        ? undefined
        : yield* Effect.try({
            try: () =>
              validateInterviewResponse(request.record.request.responseSchema, response.value),
            catch: (cause) =>
              coordinatorError(
                "respondInterview",
                cause instanceof Error ? cause.message : String(cause),
              ),
          });
      yield* complete(response.interviewRequestId, value);
    });

    const respondProjectControl = Effect.fn("RendererRequestCoordinator.respondProjectControl")(
      function* (
        connectionId: number,
        sessionId: string,
        controlRequestId: string,
        result: JsonValue,
      ) {
        const request = yield* Effect.try({
          try: () =>
            validateResponse(
              "respondProjectControl",
              controlRequestId,
              "ProjectControl",
              connectionId,
              sessionId,
            ),
          catch: (cause) =>
            cause instanceof RendererRequestCoordinatorError
              ? cause
              : coordinatorError("respondProjectControl", String(cause)),
        });
        // Session release may win while the renderer completes the requested mutation.
        if (request) yield* complete(controlRequestId, result);
      },
    );

    const respondCakeChatControl = Effect.fn("RendererRequestCoordinator.respondCakeChatControl")(
      function* (connectionId: number, controlRequestId: string, result: JsonValue) {
        const request = yield* Effect.try({
          try: () =>
            validateResponse(
              "respondCakeChatControl",
              controlRequestId,
              "CakeChatControl",
              connectionId,
            ),
          catch: (cause) =>
            cause instanceof RendererRequestCoordinatorError
              ? cause
              : coordinatorError("respondCakeChatControl", String(cause)),
        });
        if (!request)
          return yield* coordinatorError(
            "respondCakeChatControl",
            "That Cake Chat control request is no longer pending",
          );
        yield* complete(controlRequestId, result);
      },
    );

    const releaseSession = Effect.fn("RendererRequestCoordinator.releaseSession")(
      (target: SessionTarget) =>
        runTransition(
          Effect.gen(function* () {
            unbind(target);
            if (target._tag === "ProjectSession") {
              projectWorkingDirectories.delete(target.sessionId);
              if (previewBridge) yield* previewBridge.releaseSession(target.sessionId);
            }
            yield* cancelMatchingUnlocked(
              (request) =>
                request.sessionId === target.sessionId &&
                // A sidecar can resolve its parent. Its own signal/connection,
                // not the parent's runtime release, owns that tool response.
                !(request._tag === "ProjectControl" && request.origin === "discussion-session") &&
                ((target._tag === "ProjectSession" && request._tag !== "CakeChatControl") ||
                  (target._tag === "CakeChatSession" &&
                    (request._tag === "CakeChatControl" ||
                      (request._tag === "Ui" && request.targetKind === "CakeChatSession")))),
              true,
            );
          }),
        ).pipe(Effect.andThen(saveDesktopChats)),
    );

    const releaseWorkingDirectory = Effect.fn("RendererRequestCoordinator.releaseWorkingDirectory")(
      function* (workingDirectory: string) {
        const sessionIds = new Set(
          [...projectWorkingDirectories].flatMap(([sessionId, directory]) =>
            directory === workingDirectory ? [sessionId] : [],
          ),
        );
        for (const sessionId of sessionIds) {
          unbind({ _tag: "ProjectSession", sessionId });
          projectWorkingDirectories.delete(sessionId);
        }
        if (previewBridge)
          for (const sessionId of sessionIds) yield* previewBridge.releaseSession(sessionId);
        yield* cancelMatching(
          (request) =>
            request._tag !== "CakeChatControl" &&
            !(request._tag === "ProjectControl" && request.origin === "discussion-session") &&
            request.sessionId !== undefined &&
            sessionIds.has(request.sessionId),
          true,
        );
        yield* saveDesktopChats;
      },
    );

    const releaseConnection = Effect.fn("RendererRequestCoordinator.releaseConnection")(
      (connectionId: number) =>
        runTransition(
          Effect.gen(function* () {
            for (const [key, boundConnectionId] of bindings)
              if (boundConnectionId === connectionId) bindings.delete(key);
            if (previewBridge) yield* previewBridge.releaseConnection(connectionId);
            yield* cancelMatchingUnlocked(
              (request) => request.connectionId === connectionId,
              false,
            );
          }),
        ),
    );

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* cancelMatching(() => true, true);
        bindings.clear();
        projectWorkingDirectories.clear();
      }),
    );

    return RendererRequestCoordinator.of({
      connectionForSession: Effect.fn("RendererRequestCoordinator.connectionForSession")(
        (sessionId) => Effect.sync(() => boundConnection(targetOf(sessionId))),
      ),
      requestWindowStateFlush: Effect.fn("RendererRequestCoordinator.requestWindowStateFlush")(
        function* (connectionId, closing) {
          // A window that is still loading has nothing to save, and nobody to answer.
          if (!clientEvents.hasListenedForSurfaces(connectionId)) return {};
          const requestId = crypto.randomUUID();
          const completion = yield* Deferred.make<JsonValue | undefined>();
          const entry: PendingRequest = {
            _tag: "WindowStateFlush",
            sessionId: "",
            connectionId,
            completion,
          };
          const result = yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              yield* runTransition(Effect.sync(() => requests.add(requestId, entry)));
              return yield* restore(
                publishProjectEvent(connectionId, {
                  type: "window-state-flush-requested",
                  requestId,
                  closing,
                }).pipe(Effect.andThen(awaitPending(requestId, entry, undefined, 5_000))),
              ).pipe(Effect.ensuring(removePending(requestId)));
            }),
          );
          const { error, ...answer }: WindowCloseAnswer = Schema.is(WindowCloseAnswer)(result)
            ? result
            : { error: "The window did not finish saving its settings" };
          if (error !== undefined) return yield* coordinatorError("requestWindowStateFlush", error);
          return answer;
        },
      ),
      respondWindowStateFlush: Effect.fn("RendererRequestCoordinator.respondWindowStateFlush")(
        function* (connectionId, requestId, answer) {
          const request = yield* Effect.try({
            try: () =>
              validateResponse(
                "respondWindowStateFlush",
                requestId,
                "WindowStateFlush",
                connectionId,
              ),
            catch: (cause) =>
              cause instanceof RendererRequestCoordinatorError
                ? cause
                : coordinatorError("respondWindowStateFlush", String(cause)),
          });
          if (request) yield* complete(requestId, { ...answer });
        },
      ),
      pendingUserInputs: requests.pendingUserInputs,
      pendingUserInputChanges: requests.pendingUserInputChanges,
      registerProjectSession,
      bind,
      requestUi,
      requestUiForTarget,
      requestUiForConnection,
      requestInterview,
      presentAgentAction: Effect.fn("RendererRequestCoordinator.presentAgentAction")((notice) =>
        Effect.try({
          try: () =>
            requireBinding(
              {
                _tag: notice.source.kind === "cake-chat" ? "CakeChatSession" : "ProjectSession",
                sessionId: notice.source.sessionId,
              },
              true,
            ),
          catch: () => undefined,
        }).pipe(
          Effect.match({
            onFailure: () => undefined,
            onSuccess: (connectionId) => {
              clientEvents.sendTo(connectionId, { type: "agent-action-notice", ...notice });
            },
          }),
        ),
      ),
      requestWindowControl,
      respondWindowControl,
      requestSettingsHelperCall,
      respondSettingsHelperCall,
      requestViewTool,
      respondViewTool,
      recordSender,
      requestProjectControl,
      requestCakeChatControl,
      requestWidgetCapture,
      requestBrowserNative,
      respondBrowserNative,
      hasPendingBrowserScreenshot: (requestId, sessionId) =>
        Effect.sync(() => {
          const request = requests.get(requestId);
          return (
            request?._tag === "BrowserNative" &&
            request.sessionId === sessionId &&
            request.method === "Page.captureScreenshot"
          );
        }),
      requireDesktopRecipient,
      requireDesktopConnection,
      setPreviewBridge: (bridge) =>
        Effect.sync(() => {
          previewBridge = bridge;
        }),
      acquirePreview,
      respondWidgetCapture,
      hasPendingWidgetCapture: (requestId, sessionId) =>
        Effect.sync(() => {
          const request = requests.get(requestId);
          return request?._tag === "WidgetCapture" && request.sessionId === sessionId;
        }),
      cakeChatControlSnapshots: requests.cakeChatControlSnapshots,
      respondUi,
      respondInterview,
      respondProjectControl,
      respondCakeChatControl,
      releaseSession,
      releaseWorkingDirectory,
      releaseConnection,
    });
  }),
);
