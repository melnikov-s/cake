import { Effect, Layer, Option, Queue, Result, type Schema } from "effect";
import {
  ipcMain,
  type IpcMainEvent,
  type WebContents,
  type WebContentsDidStartNavigationEventParams,
} from "electron";
import { RpcServer, RpcSerialization } from "effect/rpc";
import type { FromClientEncoded } from "effect/rpc/RpcMessage";
import { isStreamSchema } from "effect/rpc/RpcSchema";
import { ClientConnections } from "../../services/clients/ClientConnections";
import {
  RendererDocumentLifetime,
  correlationIdHeader,
  rendererConnectionHeader,
} from "../protocol/RendererConnectionMiddleware";
import { rpcRequestChannel, rpcResponseChannel } from "./ElectronRpcChannels";
import { parseRendererRpcMessage } from "./ElectronRpcTransport";

interface RpcDocument {
  readonly prefix: string;
  readonly streams: Set<string>;
  readonly consent: AbortController;
  readonly lifetime: AbortController;
}

interface IncomingMessage {
  readonly connectionId: number;
  readonly message: FromClientEncoded;
  /** Only main-process interrupts lack a document. */
  readonly document?: RpcDocument;
  readonly documentLifetime?: AbortSignal;
}

function scopedRequestId(document: RpcDocument, id: string | number): string {
  return `${document.prefix}${typeof id === "number" ? "n" : "s"}${id}`;
}

function fromDocument(
  connectionId: number,
  document: RpcDocument,
  message: FromClientEncoded,
): FromClientEncoded {
  if (message._tag === "Ack" || message._tag === "Interrupt")
    return { ...message, requestId: scopedRequestId(document, message.requestId) };
  if (message._tag !== "Request") return message;
  const headers = message.headers.filter(
    ([name]) =>
      name.toLowerCase() !== rendererConnectionHeader && name.toLowerCase() !== correlationIdHeader,
  );
  return {
    ...message,
    id: scopedRequestId(document, message.id),
    headers: [
      ...headers,
      [rendererConnectionHeader, String(connectionId)],
      [correlationIdHeader, `${connectionId}:${String(message.id)}`],
    ],
  };
}

export const makeElectronRpcServerProtocolLive = (group: {
  readonly requests: ReadonlyMap<string, { readonly successSchema: Schema.Constraint }>;
}) =>
  Layer.effect(
    RpcServer.Protocol,
    Effect.gen(function* () {
      const connections = yield* ClientConnections;
      const incoming = yield* Queue.unbounded<IncomingMessage>();
      const disconnects = yield* Queue.unbounded<number>();
      const connectionIds = new Set<number>();
      const streamTags = new Set(
        Array.from(group.requests)
          .filter(([, rpc]) => isStreamSchema(rpc.successSchema))
          .map(([tag]) => tag),
      );
      const watchedConnections = new Map<number, ReturnType<typeof watchDocument>>();

      function watchDocument(connectionId: number, contents: WebContents) {
        let generation = 0;
        // Renderer request counters restart at reload, while the Effect RPC client ID
        // stays tied to this window. Scope request IDs so old exits cannot hit new RPCs.
        const nextDocument = (): RpcDocument => ({
          prefix: `${generation++}:`,
          streams: new Set(),
          consent: new AbortController(),
          lifetime: new AbortController(),
        });
        let current: RpcDocument | undefined = nextDocument();
        const retire = () => {
          const document = current;
          current = undefined;
          if (!document) return;
          document.consent.abort();
          document.lifetime.abort();
          // Interrupt through the server, including streams already waiting for an Ack.
          // Don't disconnect the window or interrupt unrelated unary requests.
          for (const requestId of document.streams) {
            Queue.offerUnsafe(incoming, {
              connectionId,
              message: { _tag: "Interrupt", requestId },
            });
          }
          document.streams.clear();
        };
        const navigation = (event: Electron.Event<WebContentsDidStartNavigationEventParams>) => {
          // Pending interactive consent still revokes on navigation intent. Streams
          // survive until commit in case the old document remains in place.
          if (event.isMainFrame && !event.isSameDocument) current?.consent.abort();
        };
        const committed = () => {
          retire();
          current = nextDocument();
        };
        const destroyed = () => {
          dispose();
          connectionIds.delete(connectionId);
          watchedConnections.delete(connectionId);
          connections.release(connectionId);
          Queue.offerUnsafe(disconnects, connectionId);
        };
        const dispose = () => {
          current?.consent.abort();
          current?.lifetime.abort();
          current = undefined;
          contents.removeListener("render-process-gone", retire);
          contents.removeListener("did-start-navigation", navigation);
          contents.removeListener("did-navigate", committed);
          contents.removeListener("destroyed", destroyed);
        };
        contents.on("render-process-gone", retire);
        contents.on("did-start-navigation", navigation);
        contents.on("did-navigate", committed);
        contents.once("destroyed", destroyed);
        return { contents, current: () => current, dispose };
      }

      const onRequest = (event: IpcMainEvent, input: unknown) => {
        const contents = event.sender;
        const frame = event.senderFrame;
        if (
          contents.isDestroyed() ||
          contents.isCrashed() ||
          !frame ||
          frame.detached ||
          frame !== contents.mainFrame
        )
          return;
        const decoded = parseRendererRpcMessage(input);
        if (Result.isFailure(decoded)) {
          console.error(
            "[cake.rpc] Rejected malformed renderer transport message",
            decoded.failure,
          );
          return;
        }
        const connectionId = connections.desktop(contents.id);
        let watched = watchedConnections.get(connectionId);
        if (!watched) {
          watched = watchDocument(connectionId, contents);
          watchedConnections.set(connectionId, watched);
        }
        const document = watched.current();
        if (!document) return;
        const message = decoded.success;
        // A notification has no reply channel (Effect allocates its own request ID).
        if (message._tag === "Request" && message.isNotification && streamTags.has(message.tag))
          return;
        // Browser open belongs to the committed document, not a navigation attempt.
        // Interactive consent still ends at navigation intent.
        const controller =
          message._tag !== "Request"
            ? undefined
            : message.tag === "browser.open-browser"
              ? document.lifetime
              : message.tag === "sessionChats.prompt" ||
                  message.tag === "projectSessions.start" ||
                  message.tag === "cakeChats.start" ||
                  message.tag === "cakeChats.tutorImportPdf" ||
                  message.tag === "cakeChats.tutorPdfChunk" ||
                  message.tag === "savedDrafts.activate" ||
                  message.tag === "dictation.prepareSpeaker" ||
                  message.tag === "dictation.transcribe"
                ? document.consent
                : undefined;
        connectionIds.add(connectionId);
        Queue.offerUnsafe(incoming, {
          connectionId,
          message: fromDocument(connectionId, document, message),
          document,
          ...(controller
            ? {
                documentLifetime: AbortSignal.any([
                  controller.signal,
                  connections.signal(connectionId),
                ]),
              }
            : null),
        });
      };

      yield* Effect.acquireRelease(
        Effect.sync(() => ipcMain.on(rpcRequestChannel, onRequest)),
        () =>
          Effect.sync(() => {
            ipcMain.removeListener(rpcRequestChannel, onRequest);
            for (const watched of watchedConnections.values()) watched.dispose();
            watchedConnections.clear();
          }),
      );

      return RpcServer.Protocol.of({
        run: (writeRequest) =>
          Effect.forever(
            Queue.take(incoming).pipe(
              Effect.flatMap(({ connectionId, message, document, documentLifetime }) => {
                const watched = watchedConnections.get(connectionId);
                if (!watched || (document && watched.current() !== document)) return Effect.void;
                if (message._tag === "Request" && streamTags.has(message.tag))
                  document?.streams.add(String(message.id));
                const write = writeRequest(connectionId, message);
                return documentLifetime
                  ? write.pipe(Effect.provideService(RendererDocumentLifetime, documentLifetime))
                  : write;
              }),
            ),
          ),
        disconnects,
        send: (connectionId, response) =>
          Effect.sync(() => {
            const watched = watchedConnections.get(connectionId);
            const document = watched?.current();
            if (
              !watched ||
              !document ||
              watched.contents.isDestroyed() ||
              watched.contents.isCrashed()
            )
              return;
            if (response._tag === "Chunk" || response._tag === "Exit") {
              const id = response.requestId;
              if (typeof id !== "string" || !id.startsWith(document.prefix)) return;
              if (response._tag === "Exit") document.streams.delete(id);
              const encoded = id.slice(document.prefix.length);
              const requestId = encoded[0] === "n" ? Number(encoded.slice(1)) : encoded.slice(1);
              watched.contents.send(rpcResponseChannel, { ...response, requestId });
              return;
            }
            watched.contents.send(rpcResponseChannel, response);
          }),
        end: (connectionId) =>
          Effect.sync(() => {
            connectionIds.delete(connectionId);
          }),
        clientIds: Effect.sync(() => new Set(connectionIds)),
        initialMessage: Effect.succeed(Option.none()),
        supportsAck: true,
        supportsTransferables: false,
        supportsSpanPropagation: true,
        supportsNotifications: false,
        codecFor: RpcSerialization.json.codecFor,
      });
    }),
  );
