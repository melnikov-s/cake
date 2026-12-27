import type { Server, ServerOptions, ServerResponse } from "node:http";
import type { Socket } from "node:net";

/** A browser opens at most a few hundred at once, each for milliseconds. */
export const MAX_WAITING = 256;
const HEADERS_MS = 10_000;
const REQUEST_MS = 20_000;
const IDLE_MS = 30_000;

/** `smallBodies`: nothing but the sign-in form is uploaded over HTTP, so a body can't take long. */
export const connectionDeadlines = (smallBodies: boolean): ServerOptions => ({
  maxHeaderSize: 16_384,
  headersTimeout: HEADERS_MS,
  ...(smallBodies ? { requestTimeout: REQUEST_MS } : null),
  connectionsCheckingInterval: 1_000,
});

/**
 * Bounds the connections that nobody was let in on: new ones, idle ones, and those that are being
 * refused or signing in. At the limit the oldest is closed, so holding connections open can't keep
 * others out. Admitted requests and WebSockets have no limit here.
 */
export function limitWaitingConnections(server: Server) {
  // Node drops headers past its default count without an error, and so could drop a proxy's mark.
  server.maxHeadersCount = 0;
  // Insertion order is age.
  const waiting = new Set<Socket>();
  const wait = (socket: Socket) => {
    if (socket.destroyed) return;
    waiting.delete(socket);
    waiting.add(socket);
    if (waiting.size <= MAX_WAITING) return;
    const oldest = waiting.values().next().value;
    if (oldest) {
      waiting.delete(oldest);
      oldest.destroy();
    }
  };
  server.on("connection", (socket) => {
    wait(socket);
    socket.setTimeout(IDLE_MS);
    socket.once("close", () => waiting.delete(socket));
  });
  return {
    /** Call for each request first: a proxy sends different people over one connection. */
    begin(response: ServerResponse) {
      const { socket } = response;
      if (!socket) return;
      socket.setTimeout(IDLE_MS);
      response.once("close", () => wait(socket));
    },
    admit(socket: Socket) {
      waiting.delete(socket);
      socket.setTimeout(0);
    },
  };
}
