import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import { Deferred, Effect, Layer, ManagedRuntime, Option, Schema, Stream } from "effect";
import { Rpc, RpcGroup, RpcServer } from "effect/rpc";
import { ApplicationEventsRpc } from "../../../src/ipc/protocol/FoundationRpc";
import {
  RendererConnection,
  RendererConnectionMiddleware,
  RendererConnectionMiddlewareLive,
  RendererDocumentLifetime,
} from "../../../src/ipc/protocol/RendererConnectionMiddleware";
import { makeElectronRpcServerProtocolLive } from "../../../src/ipc/transport/ElectronRpcServerProtocol";
import { ClientConnectionsLive } from "../../../src/services/clients/ClientConnections";
import { ClientEvents } from "../../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../../src/services/clients/ClientEventsLive";

const rpc = RpcGroup.make(
  Rpc.make("fixture.identity", { success: Schema.Int }),
  Rpc.make("fixture.turn", { success: Schema.String }),
  Rpc.make("cakeChats.tutorImportPdf", { success: Schema.Boolean }),
  Rpc.make("cakeChats.tutorPdfChunk", { success: Schema.Boolean }),
)
  .merge(ApplicationEventsRpc)
  .middleware(RendererConnectionMiddleware);

const streams = new Map<number, number>();
const finishTurn = Deferred.makeUnsafe<void>();
let turn: "idle" | "running" | "completed" = "idle";
let tutorImportDocument: AbortSignal | undefined;
const handlers = rpc.toLayer({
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
const runtime = ManagedRuntime.make(
  RpcServer.layer(rpc, { disableFatalDefects: true }).pipe(
    Layer.provide(Layer.merge(handlers, RendererConnectionMiddlewareLive)),
    Layer.provide(
      makeElectronRpcServerProtocolLive(rpc).pipe(Layer.provide(ClientConnectionsLive)),
    ),
    Layer.provideMerge(ClientEventsLive),
  ),
);

const fixture = {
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
