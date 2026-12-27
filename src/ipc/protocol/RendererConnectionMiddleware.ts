import { Context, Effect, Layer, Option, Predicate, Schema } from "effect";
import { RpcMiddleware } from "effect/rpc";
import { Headers } from "effect/http";
import { userActionHeader } from "./user-action-header";
import { BackendRecovery } from "../../services/startup/BackendRecovery";

export const rendererConnectionHeader = "x-cake-renderer-connection";
export const correlationIdHeader = "x-cake-correlation-id";
/** Which signed-in browser a network request comes from. */
export const signInIdHeader = "x-cake-sign-in";
/** Set only by a host's own transport. Whatever a client sends under these names is dropped. */
const trustedHeaders = new Set([rendererConnectionHeader, correlationIdHeader, signInIdHeader]);
export const isTrustedHeader = (name: string) => trustedHeaders.has(name.toLowerCase());

export interface RendererConnectionInfo {
  readonly connectionId: number;
  readonly correlationId: string;
  readonly signInId?: string | undefined;
}

export class RendererConnection extends Context.Service<
  RendererConnection,
  RendererConnectionInfo
>()("cake/ipc/RendererConnection") {}

/** Main-process only. Captured at native IPC ingress, never decoded from a client. */
export class RendererDocumentLifetime extends Context.Service<
  RendererDocumentLifetime,
  AbortSignal
>()("cake/ipc/RendererDocumentLifetime") {}

export class RendererConnectionMiddleware extends RpcMiddleware.Service<
  RendererConnectionMiddleware,
  { provides: RendererConnection }
>()("cake/ipc/RendererConnectionMiddleware", {
  error: Schema.Never,
}) {}

const rendererConnectionMiddleware: RendererConnectionMiddleware["Service"] = (effect, options) => {
  const connectionId = Number(
    Option.getOrUndefined(Headers.get(options.headers, rendererConnectionHeader)),
  );
  const correlationId = Option.getOrElse(Headers.get(options.headers, correlationIdHeader), () =>
    String(options.requestId),
  );
  if (!Number.isSafeInteger(connectionId) || connectionId < 1)
    return Effect.die("RPC request is missing its trusted renderer connection identity");
  const signInId = Option.getOrUndefined(Headers.get(options.headers, signInIdHeader));
  const { payload } = options;
  // Only the request's own span is described; the operations inside share its trace.
  return Effect.annotateCurrentSpan({
    "cake.rpc.connection_id": connectionId,
    "cake.rpc.correlation_id": correlationId,
    "cake.action": Option.getOrUndefined(Headers.get(options.headers, userActionHeader)),
    sessionId:
      Predicate.isObject(payload) && "sessionId" in payload ? payload.sessionId : undefined,
  }).pipe(
    Effect.andThen(effect),
    Effect.provideService(RendererConnection, { connectionId, correlationId, signInId }),
    Effect.annotateLogs({
      "cake.rpc.connection_id": connectionId,
      "cake.rpc.correlation_id": correlationId,
      "cake.rpc.method": options.rpc._tag,
    }),
  );
};

export const RendererConnectionMiddlewareLive = Layer.effect(
  RendererConnectionMiddleware,
  Effect.gen(function* () {
    // Remote native hosts have no backend. Their native RPCs remain independent.
    // Only host discovery/build handshake, native snapshot hydration/persistence,
    // legacy draft import and the flush stream bypass reconciliation locally.
    // These cannot execute a session. Draft activation stays gated.
    const recovery = yield* Effect.serviceOption(BackendRecovery);
    return RendererConnectionMiddleware.of((effect, options) =>
      rendererConnectionMiddleware(
        Option.isSome(recovery) &&
          ![
            "desktopHost.current",
            "backendConnection.connect",
            "savedDrafts.create",
            "windowState.load",
            "windowState.save",
            "windowState.respondFlush",
            "electron.observeSurfaceEvents",
          ].includes(options.rpc._tag)
          ? Effect.andThen(recovery.value.awaitReady(), effect)
          : effect,
        options,
      ),
    );
  }),
);
