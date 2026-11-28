import { join } from "node:path";
import { app, BrowserWindow, WebContentsView, webContents } from "electron";
import { Deferred, Effect, Layer, ManagedRuntime, Option, Schema, Stream } from "effect";
import { Rpc, RpcGroup, RpcServer } from "effect/rpc";
import { BrowserRpc } from "../../../src/ipc/protocol/BrowserRpc";
import { browserHandlers } from "../../../src/ipc/server/BrowserHandlers";
import { makeBrowserLive } from "../../../src/services/browser/BrowserLive";
import { Electron } from "../../../src/services/electron/Electron";
import { ApplicationEventsRpc } from "../../../src/ipc/protocol/FoundationRpc";
import {
  RendererConnection,
  RendererConnectionMiddleware,
  RendererConnectionMiddlewareLive,
  RendererDocumentLifetime,
} from "../../../src/ipc/protocol/RendererConnectionMiddleware";
import { makeElectronRpcServerProtocolLive } from "../../../src/ipc/transport/ElectronRpcServerProtocol";
import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../../src/services/clients/ClientConnections";
import { ClientEvents } from "../../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../../src/services/clients/ClientEventsLive";

const rpc = RpcGroup.make(
  Rpc.make("fixture.identity", { success: Schema.Int }),
  Rpc.make("fixture.turn", { success: Schema.String }),
  Rpc.make("cakeChats.tutorImportPdf", { success: Schema.Boolean }),
  Rpc.make("cakeChats.tutorPdfChunk", { success: Schema.Boolean }),
)
  .merge(ApplicationEventsRpc, BrowserRpc)
  .middleware(RendererConnectionMiddleware);

const streams = new Map<number, number>();
const finishTurn = Deferred.makeUnsafe<void>();
let turn: "idle" | "running" | "completed" = "idle";
let tutorImportDocument: AbortSignal | undefined;
const handlers = rpc.toLayer({
  ...browserHandlers,
  "application.observeEvents": () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { connectionId } = yield* RendererConnection;
        const events = yield* ClientEvents;
        yield* Effect.acquireRelease(
          Effect.sync(() => streams.set(connectionId, (streams.get(connectionId) ?? 0) + 1)),
          () => Effect.sync(() => streams.set(connectionId, (streams.get(connectionId) ?? 1) - 1)),
        );
        return events.application(connectionId);
      }),
    ),
  "fixture.identity": () => Effect.map(RendererConnection, ({ connectionId }) => connectionId),
  "cakeChats.tutorImportPdf": () =>
    Effect.map(Effect.serviceOption(RendererDocumentLifetime), (document) => {
      tutorImportDocument = Option.getOrUndefined(document);
      return tutorImportDocument?.aborted === false;
    }),
  "cakeChats.tutorPdfChunk": () =>
    Effect.map(
      Effect.serviceOption(RendererDocumentLifetime),
      (document) => Option.getOrUndefined(document)?.aborted === false,
    ),
  "fixture.turn": () =>
    Effect.gen(function* () {
      turn = "running";
      yield* Deferred.await(finishTurn);
      turn = "completed";
      return "old document result";
    }),
});
// Only the window lookup is fixture-owned. Browser handlers, BrowserLive and
// native views run through the same transport as the application.
const fixtureElectron = Layer.unwrap(
  Effect.map(ClientConnections, (clients) =>
    Layer.mock(Electron, {
      requireRendererConnection: (connectionId) => {
        const id = clients.nativeId(connectionId);
        const contents = id === undefined ? undefined : webContents.fromId(id);
        if (!contents) throw new Error("Fixture window is unavailable");
        return contents;
      },
      fullscreenSurfaceChanges: () => Stream.never,
    }),
  ),
);
const runtime = ManagedRuntime.make(
  RpcServer.layer(rpc, { disableFatalDefects: true }).pipe(
    Layer.provide(Layer.merge(handlers, RendererConnectionMiddlewareLive)),
    Layer.provide(makeElectronRpcServerProtocolLive(rpc)),
    Layer.provide(makeBrowserLive().pipe(Layer.provide(fixtureElectron))),
    Layer.provideMerge(ClientEventsLive),
    Layer.provide(ClientConnectionsLive),
  ),
);

const fixture = {
  browserViews: (windowId: number) => {
    const window = BrowserWindow.fromId(windowId);
    if (!window) throw new Error("Fixture window did not exist");
    const windowIds = new Set(BrowserWindow.getAllWindows().map((item) => item.webContents.id));
    return {
      all: webContents.getAllWebContents().filter((contents) => !windowIds.has(contents.id)).length,
      attached: window.contentView.children.flatMap((view) =>
        view instanceof WebContentsView
          ? [
              {
                id: view.webContents.id,
                url: view.webContents.getURL(),
                visible: view.getVisible(),
              },
            ]
          : [],
      ),
    };
  },
  counts: (target: number, other: number) => ({
    target: streams.get(target) ?? 0,
    other: streams.get(other) ?? 0,
    turn,
  }),
  publish: (connectionId: number, count: number) =>
    runtime.runSync(
      Effect.map(ClientEvents, (events) => {
        let accepted = 0;
        for (let index = 0; index < count; index++) {
          if (
            events.sendTo(connectionId, {
              type: "notification",
              title: `Event ${index + 1}`,
              message: "Fixture notification",
              tone: "info",
            })
          )
            accepted++;
        }
        return accepted;
      }),
    ),
  tutorImportRevoked: () => tutorImportDocument?.aborted ?? null,
  finishTurn: () => {
    Deferred.doneUnsafe(finishTurn, Effect.void);
  },
};
export type RpcDocumentLifetimeFixture = typeof fixture;
Reflect.set(globalThis, "rpcDocumentLifetimeFixture", fixture);

app.setPath("userData", join(import.meta.dirname, "user-data"));
app.setPath("crashDumps", join(import.meta.dirname, "crash-dumps"));
app.dock?.hide();
app.on("window-all-closed", () => {});

void app.whenReady().then(async () => {
  await runtime.context();
  for (const name of ["target", "other"]) {
    const window = new BrowserWindow({
      show: false,
      focusable: false,
      webPreferences: { preload: join(import.meta.dirname, "preload.cjs"), sandbox: true },
    });
    await window.loadFile(join(import.meta.dirname, `${name}.html`));
  }
});
