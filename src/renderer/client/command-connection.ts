import { Schema } from "effect";
import { Socket } from "effect/socket";
import { RpcClientError } from "effect/rpc";
import type { HostConnection } from "../stores/context/HostConnectionContext";
import { ClientError } from "./Client";
import { deliveryOf } from "./command-delivery-policy";

/** Long enough for a quick reconnect. A change should not happen long after it was asked for. */
export const COMMAND_WAIT_MS = 15_000;

/** The connection ended before the answer. */
export class ConnectionLostError extends ClientError {
  constructor(operation: string, cause: unknown) {
    super(
      "transport",
      operation,
      "The connection was lost before Cake answered, so this may or may not have happened. Check here before you try again.",
      cause instanceof Error ? (cause.stack ?? cause.message) : String(cause),
    );
  }
}

const isSocketFailure = Schema.is(Socket.SocketErrorReason);

export const isConnectionLoss = (error: unknown): boolean =>
  error instanceof ConnectionLostError ||
  (error instanceof RpcClientError.RpcClientError && isSocketFailure(error.reason));

/**
 * Runs a request that is not a message. A read is repeated until it is answered. Anything else
 * waits for a connection, but once sent it is never sent again.
 */
export async function overConnection<Value>(
  connection: HostConnection,
  operation: string,
  attempt: () => Promise<Value>,
  signal: AbortSignal | undefined,
): Promise<Value> {
  const read = deliveryOf(operation) === "read";
  for (let failures = 0; ; failures += 1) {
    await connected(connection, operation, signal, read);
    try {
      return await attempt();
    } catch (error) {
      if (!read || !isConnectionLoss(error)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(250 * 2 ** failures, 5_000)));
  }
}

async function connected(
  connection: HostConnection,
  operation: string,
  signal: AbortSignal | undefined,
  read: boolean,
) {
  if (connection.connected && !signal?.aborted) return;
  const limit = read ? [] : [AbortSignal.timeout(COMMAND_WAIT_MS)];
  try {
    await connection.whenConnected(AbortSignal.any([...(signal ? [signal] : []), ...limit]));
  } catch {
    throw signal?.aborted
      ? new ClientError("interrupted", operation, "The operation was cancelled", operation)
      : new ClientError(
          "transport",
          operation,
          "Cake is not connected, so nothing was changed.",
          operation,
        );
  }
}
