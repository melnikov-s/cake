import type { Socket } from "node:net";
import { Effect, Predicate, Result, Schema, Semaphore } from "effect";
import type { FromServerEncoded, RequestEncoded } from "effect/rpc/RpcMessage";
import { ArtifactRuntimeError } from "../contracts/artifacts/artifact-runtime";
import { ArtifactStateError } from "../contracts/artifacts/artifact-state";
import {
  MAX_BROWSER_MESSAGE_BYTES,
  MAX_BROWSER_SAVE_BYTES,
  saveTooLarge,
  StateSaveCommand,
} from "../contracts/artifacts/large-state-saves";
import { parseRendererRpcMessage } from "../ipc/transport/ElectronRpcTransport";

/** A little more than a save may have: the save that is too large must arrive to be refused alone. */
export const MAX_SIGNED_IN_FRAME_BYTES = MAX_BROWSER_SAVE_BYTES + MAX_BROWSER_MESSAGE_BYTES;
/** What the large saves of all browsers may have together until they are answered. */
const MAX_BYTES_AT_ONCE = 2 * MAX_BROWSER_SAVE_BYTES;

const isSaveCall = Schema.is(Schema.Struct({ command: StateSaveCommand }));
/** What the request fails with if it is too large. `undefined` if it is no save. */
const saveError = ({ tag, payload }: RequestEncoded, message: string) => {
  if (tag === "artifacts.stateReplace" || tag === "artifacts.stateUpdate")
    return Schema.encodeSync(ArtifactStateError)(new ArtifactStateError({ message }));
  return tag === "artifacts.cakeCall" && isSaveCall(payload)
    ? Schema.encodeSync(ArtifactRuntimeError)(
        new ArtifactRuntimeError({ operation: "call", message }),
      )
    : undefined;
};

/** The request, if it saves a widget's data and gets an answer. */
const readSave = (data: string | Uint8Array, size: number) => {
  try {
    const text = Predicate.isString(data) ? data : Buffer.from(data).toString("utf8");
    const parsed = parseRendererRpcMessage(JSON.parse(text));
    if (Result.isFailure(parsed)) return undefined;
    const message = parsed.success;
    if (message._tag !== "Request" || message.isNotification) return undefined;
    const error = saveError(message, saveTooLarge(size, MAX_BROWSER_SAVE_BYTES));
    return error && { id: message.id, error };
  } catch {
    return undefined;
  }
};

/**
 * Lets signed-in browsers save widget data in messages that are larger than all others. Each holds
 * its size from before it is parsed until it is answered. Without room, a connection waits and Cake
 * reads nothing more from it.
 */
export const makeLargeSaves = Effect.gen(function* () {
  const room = yield* Semaphore.make(MAX_BYTES_AT_ONCE);
  const connections = new WeakMap<Socket, Map<string | number, number>>();

  const connect = Effect.fn("LargeSaves.connect")(function* (socket: Socket) {
    const saves = new Map<string | number, number>();
    connections.set(socket, saves);
    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => {
        const held = [...saves.values()].reduce((total, size) => total + size, 0);
        saves.clear();
        return room.release(held);
      }),
    );
    /** `undefined` for any other message. Otherwise the save goes on, or has this answer. */
    return Effect.fn("LargeSaves.admit")((data: string | Uint8Array, size: number) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* restore(room.take(size));
          const save = readSave(data, size);
          if (save && size <= MAX_BROWSER_SAVE_BYTES) {
            saves.set(save.id, (saves.get(save.id) ?? 0) + size);
            return { accepted: true } as const;
          }
          yield* room.release(size);
          if (!save) return undefined;
          const answer: FromServerEncoded = {
            _tag: "Exit",
            requestId: save.id,
            exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: save.error }] },
          };
          return { accepted: false, answer: JSON.stringify(answer) } as const;
        }),
      ),
    );
  });

  const answered = (socket: Socket, requestId: string | number) =>
    Effect.suspend(() => {
      const saves = connections.get(socket);
      const held = saves?.get(requestId);
      if (held === undefined) return Effect.void;
      saves?.delete(requestId);
      return Effect.asVoid(room.release(held));
    });

  return { connect, answered };
});
