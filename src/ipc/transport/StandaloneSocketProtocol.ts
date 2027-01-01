import { createHash } from "node:crypto";
import type { Socket } from "node:net";
import { NodeSocketServer } from "@effect/platform-node-shared";
import { Effect, Layer, Option, Queue, Result } from "effect";
import { releaseConnectionResources } from "../../domain/clients/clientConnectionResources";
import { RpcServer } from "effect/rpc";
import { ClientConnections } from "../../services/clients/ClientConnections";
import { ClientWorkspaces } from "../../services/clients/ClientWorkspaces";
import { SignedInBrowsersAccess } from "../../services/remote-access/SignedInBrowsersAccess";
import {
  correlationIdHeader,
  isTrustedHeader,
  rendererConnectionHeader,
  signInIdHeader,
} from "../protocol/RendererConnectionMiddleware";
import { parseRendererRpcMessage } from "./ElectronRpcTransport";

/** The correlation ID is written to the log, and a client chooses its request IDs. */
const loggableId = (id: string) =>
  /^\w{1,40}$/.test(id) ? id : createHash("sha256").update(id).digest("hex").slice(0, 16);

/**
 * Effect's endpoint-local socket IDs are mapped to the shared process client authority. `answered`
 * runs once a request has its last answer.
 */
export const standaloneSocketProtocol = (
  answered: (socket: Socket, requestId: string | number) => Effect.Effect<void>,
) =>
  Layer.effect(
    RpcServer.Protocol,
    Effect.gen(function* () {
      const backing = yield* RpcServer.makeProtocolSocketServer;
      const workspaces = yield* ClientWorkspaces;
      const disconnects = yield* Queue.unbounded<number>();
      const connections = yield* ClientConnections;
      const { signInOf } = yield* SignedInBrowsersAccess;
      const active = new Map<number, number>();
      const sockets = new Map<number, Socket>();
      const release = Effect.fn("StandaloneSocketProtocol.release")(function* (socketId: number) {
        const connectionId = active.get(socketId);
        if (connectionId === undefined) return;
        active.delete(socketId);
        sockets.delete(socketId);
        connections.release(connectionId);
        workspaces.releaseConnection(connectionId);
        yield* releaseConnectionResources(connectionId);
      }, Effect.uninterruptible);

      // This finalizer also covers listener shutdown, when the queue consumer itself is interrupted.
      yield* Effect.addFinalizer(() =>
        Effect.forEach([...active.keys()], release, { discard: true }),
      );
      yield* Effect.forever(
        Queue.take(backing.disconnects).pipe(
          Effect.tap(release),
          Effect.flatMap((id) => Queue.offer(disconnects, id)),
        ),
      ).pipe(Effect.forkScoped);

      return RpcServer.Protocol.of({
        ...backing,
        disconnects,
        send: (socketId, response, transferables) => {
          const sent = backing.send(socketId, response, transferables);
          const socket = response._tag === "Exit" ? sockets.get(socketId) : undefined;
          return response._tag === "Exit" && socket
            ? Effect.ensuring(sent, answered(socket, response.requestId))
            : sent;
        },
        run: (writeRequest) =>
          backing.run((socketId, input) => {
            const decoded = parseRendererRpcMessage(input);
            if (Result.isFailure(decoded)) return Effect.void;
            const message = decoded.success;
            let connectionId = active.get(socketId);
            if (connectionId === undefined) {
              connectionId = connections.socket();
              active.set(socketId, connectionId);
            }
            if (message._tag !== "Request") return writeRequest(socketId, message);
            // Filter case-insensitively BEFORE Effect Headers normalizes header names. Neither the
            // upgrade request nor RPC payload may impersonate another connection/correlation.
            const headers = message.headers.filter(([name]) => !isTrustedHeader(name));
            headers.push(
              [rendererConnectionHeader, String(connectionId)],
              [correlationIdHeader, `${connectionId}:${loggableId(String(message.id))}`],
            );
            return Effect.flatMap(
              Effect.serviceOption(NodeSocketServer.IncomingMessage),
              (upgrade) => {
                if (Option.isSome(upgrade)) sockets.set(socketId, upgrade.value.socket);
                const signInId = Option.isSome(upgrade)
                  ? signInOf(upgrade.value.socket)
                  : undefined;
                if (signInId) {
                  headers.push([signInIdHeader, signInId]);
                  connections.signedIn(connectionId, signInId);
                }
                return writeRequest(socketId, { ...message, headers });
              },
            );
          }),
      });
    }),
  );
