import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { Socket } from "node:net";
import type { NetworkAmount } from "../../contracts/application/network-use";

type Direction = "opened" | "accepted";
export interface NetworkTotals {
  readonly opened: NetworkAmount;
  readonly accepted: NetworkAmount;
}
type Listener = Parameters<typeof subscribe>[1];
interface SocketMessage {
  readonly socket: Socket;
}

/** Traffic inside the computer never reaches a network. Pipes have no address. */
export const leavesComputer = (address: string | undefined) =>
  address !== undefined && !/^(?:::ffff:)?127\.|^::1$/.test(address);

/**
 * Counts the bytes of this process's own sockets. Node announces each socket it creates, also
 * below `fetch`, HTTP, TLS and WebSockets, and each socket counts its own bytes, so nothing is
 * read, wrapped or copied. Addresses are only compared with the computer's own.
 */
export function makeNetworkMeter(
  counts: (address: string | undefined) => boolean = leavesComputer,
) {
  const empty = () => ({ receivedBytes: 0, sentBytes: 0, connections: 0 });
  const closed = { opened: empty(), accepted: empty() };
  const open = new Map<Socket, Direction>();
  const add = (total: ReturnType<typeof empty>, socket: Socket) => {
    total.receivedBytes += socket.bytesRead;
    total.sentBytes += socket.bytesWritten;
  };
  const watch = (socket: Socket, direction: Direction) => {
    if (open.has(socket) || !counts(socket.remoteAddress)) return;
    closed[direction].connections += 1;
    open.set(socket, direction);
    socket.once("close", () => {
      if (open.delete(socket)) add(closed[direction], socket);
    });
  };
  // SAFETY: Node documents `{ socket: net.Socket }` as the message of this channel.
  const client = (({ socket }: SocketMessage) => {
    socket.once("connect", () => watch(socket, "opened"));
  }) as Listener;
  // SAFETY: as above, for the sockets that a server accepted.
  const server = (({ socket }: SocketMessage) => watch(socket, "accepted")) as Listener;
  return {
    start: () => {
      subscribe("net.client.socket", client);
      subscribe("net.server.socket", server);
    },
    stop: () => {
      unsubscribe("net.client.socket", client);
      unsubscribe("net.server.socket", server);
    },
    /** Since the start, with what open connections have carried so far. */
    totals: (): NetworkTotals => {
      const totals = { opened: { ...closed.opened }, accepted: { ...closed.accepted } };
      for (const [socket, direction] of open) add(totals[direction], socket);
      return totals;
    },
  };
}
export type NetworkMeter = ReturnType<typeof makeNetworkMeter>;
