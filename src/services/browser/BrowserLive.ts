import { BrowserWindow } from "electron";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { jsonValueSchema } from "../../contracts/serialization/json-contract";
import { Electron } from "../electron/Electron";
import { ClientEvents } from "../clients/ClientEvents";
import { ProjectAccess } from "../projects/ProjectAccess";
import { Browser } from "./Browser";
import { BrowserError } from "../../contracts/browser/browser-errors";
import { BrowserRuntime } from "./BrowserRuntime";

const browserError = (operation: string, cause: unknown) =>
  new BrowserError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

export const makeBrowserLive = (remote = false) =>
  Layer.effect(
    Browser,
    Effect.gen(function* () {
      const electron = yield* Electron;
      const clientEvents = yield* ClientEvents;
      const projectAccess = yield* Effect.serviceOption(ProjectAccess);
      const runtime = new BrowserRuntime({
        allowOwnerTransfer: !remote,
        emit: (ownerId, event) => {
          electron.requireRendererConnection(ownerId);
          clientEvents.sendTo(ownerId, event);
        },
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => runtime.dispose()));
      yield* electron.fullscreenSurfaceChanges().pipe(
        Stream.runForEach(({ connectionId, open }) =>
          Effect.sync(() => runtime.setFullscreenSurfaceOpen(connectionId, open)),
        ),
        Effect.forkScoped,
      );

      const native = <A>(operation: string, execute: (signal: AbortSignal) => Promise<A>) =>
        Effect.tryPromise({ try: execute, catch: (cause) => browserError(operation, cause) });
      const sync = <A>(operation: string, execute: () => A) =>
        Effect.try({ try: execute, catch: (cause) => browserError(operation, cause) });

      const ownsView = Effect.fn("Browser.ownsView")(function* (
        operation: string,
        sessionId: string,
        connectionId: number,
      ) {
        const owner = yield* Effect.result(sync(operation, () => runtime.owner(sessionId)));
        if (owner._tag === "Failure") {
          if (owner.failure.message === "Browser mode is not open") return false;
          return yield* owner.failure;
        }
        if (owner.success !== connectionId)
          return yield* browserError(
            operation,
            new Error("Browser view belongs to another window"),
          );
        return true;
      });
      return Browser.of({
        open: Effect.fn("Browser.open")(function* (connectionId, input, document) {
          const sender = yield* sync("open", () =>
            electron.requireRendererConnection(connectionId),
          );
          const window = BrowserWindow.fromWebContents(sender);
          if (!window)
            return yield* browserError("open", new Error("Browser window is unavailable"));
          return yield* native("open", (signal) =>
            runtime.open(
              connectionId,
              window,
              input.sessionId,
              input.url,
              document ? AbortSignal.any([signal, document]) : signal,
              input.startupUrl,
            ),
          );
        }),
        closeSession: Effect.fn("Browser.closeSession")((connectionId, sessionId) =>
          sync("closeSession", () => {
            electron.requireRendererConnection(connectionId);
            runtime.closeSession(connectionId, sessionId);
          }),
        ),
        state: Effect.fn("Browser.state")((connectionId, sessionId) =>
          sync("state", () => {
            electron.requireRendererConnection(connectionId);
            return runtime.stateForOwner(connectionId, sessionId);
          }),
        ),
        updateBounds: Effect.fn("Browser.updateBounds")((connectionId, bounds) =>
          sync("updateBounds", () => {
            electron.requireRendererConnection(connectionId);
            return runtime.updateBounds(connectionId, bounds);
          }),
        ),
        navigate: Effect.fn("Browser.navigate")((connectionId, sessionId, url) =>
          native("navigate", (signal) => {
            electron.requireRendererConnection(connectionId);
            return runtime.navigate(connectionId, sessionId, url, signal);
          }),
        ),
        action: Effect.fn("Browser.action")((connectionId, sessionId, action) =>
          sync("action", () => {
            electron.requireRendererConnection(connectionId);
            return runtime.action(connectionId, sessionId, action);
          }),
        ),
        inspect: Effect.fn("Browser.inspect")((connectionId, sessionId) =>
          native("inspect", () => {
            electron.requireRendererConnection(connectionId);
            return runtime.inspect(connectionId, sessionId);
          }),
        ),
        nativeEnter: Effect.fn("Browser.nativeEnter")(
          function* (connectionId, sessionId, workingDirectory, startupUrl) {
            const sender = yield* sync("nativeEnter", () =>
              electron.requireRendererConnection(connectionId),
            );
            const window = BrowserWindow.fromWebContents(sender);
            if (!window)
              return yield* browserError("nativeEnter", new Error("Browser window is unavailable"));
            yield* native("nativeEnter", (signal) =>
              runtime.open(
                connectionId,
                window,
                sessionId,
                undefined,
                signal,
                startupUrl,
                "automation",
              ),
            );
            clientEvents.sendTo(connectionId, {
              type: "browser-entered",
              sessionId,
              workspacePath: workingDirectory,
            });
          },
        ),
        nativeCdp: Effect.fn("Browser.nativeCdp")(
          function* (connectionId, sessionId, method, params, timeoutMs) {
            yield* sync("nativeCdp", () => electron.requireRendererConnection(connectionId));
            if (!(yield* ownsView("nativeCdp", sessionId, connectionId)))
              return { status: "mode-required" as const };
            const value = yield* native("nativeCdp", (signal) =>
              runtime.sendCdp(sessionId, method, params, signal, timeoutMs),
            );
            return { status: "completed" as const, value };
          },
        ),
        nativeEvents: Effect.fn("Browser.nativeEvents")(
          function* (connectionId, sessionId, methods, limit, clear) {
            yield* sync("nativeEvents", () => electron.requireRendererConnection(connectionId));
            if (!(yield* ownsView("nativeEvents", sessionId, connectionId)))
              return { status: "mode-required" as const };
            const value = yield* sync("nativeEvents", () =>
              runtime.takeCdpEvents(sessionId, methods, limit, clear),
            );
            return { status: "completed" as const, value };
          },
        ),
        enterProjectBrowser: Effect.fn("Browser.enterProjectBrowser")(
          function* (sessionId, workingDirectory, startupUrl) {
            if (
              Option.isNone(projectAccess) ||
              !(yield* projectAccess.value.isAllowed(workingDirectory))
            )
              return yield* browserError(
                "enterProjectBrowser",
                new Error("Project path is not allowed"),
              );
            const candidates = electron.windowsForWorkspace(workingDirectory);
            const selected =
              candidates.find(([, window]) => window.isFocused()) ?? candidates.at(0);
            if (!selected)
              return yield* browserError(
                "enterProjectBrowser",
                new Error("No Cake window has this project open"),
              );
            const [ownerId, window] = selected;
            yield* native("enterProjectBrowser", (signal) =>
              runtime.open(ownerId, window, sessionId, undefined, signal, startupUrl, "automation"),
            );
            clientEvents.sendTo(ownerId, {
              type: "browser-entered",
              sessionId,
              workspacePath: workingDirectory,
            });
          },
        ),
        sendProjectCdp: Effect.fn("Browser.sendProjectCdp")(
          function* (sessionId, workingDirectory, method, params, timeoutMs) {
            if (
              Option.isNone(projectAccess) ||
              !(yield* projectAccess.value.isAllowed(workingDirectory))
            )
              return yield* browserError("cdp", new Error("Project path is not allowed"));
            if (yield* Effect.isFailure(Effect.try(() => runtime.state(sessionId))))
              return { status: "mode-required" as const };
            const value = yield* native("cdp", (signal) =>
              runtime.sendCdp(sessionId, method, params, signal, timeoutMs),
            );
            const decoded = yield* Schema.decodeUnknownEffect(jsonValueSchema)(value).pipe(
              Effect.mapError((cause) => browserError("cdp", cause)),
            );
            return { status: "completed" as const, value: decoded };
          },
        ),
        takeProjectCdpEvents: Effect.fn("Browser.takeProjectCdpEvents")(
          function* (sessionId, workingDirectory, methods, limit, clear) {
            if (
              Option.isNone(projectAccess) ||
              !(yield* projectAccess.value.isAllowed(workingDirectory))
            )
              return yield* browserError("cdpEvents", new Error("Project path is not allowed"));
            if (yield* Effect.isFailure(Effect.try(() => runtime.state(sessionId))))
              return { status: "mode-required" as const };
            const value = yield* sync("cdpEvents", () =>
              runtime.takeCdpEvents(sessionId, methods, limit, clear),
            );
            const decoded = yield* Schema.decodeUnknownEffect(jsonValueSchema)(value).pipe(
              Effect.mapError((cause) => browserError("cdpEvents", cause)),
            );
            return { status: "completed" as const, value: decoded };
          },
        ),
        closeForWindow: Effect.fn("Browser.closeForWindow")((ownerId) =>
          Effect.sync(() => runtime.closeForWindow(ownerId)),
        ),
      });
    }),
  );

export const BrowserLive = makeBrowserLive();
