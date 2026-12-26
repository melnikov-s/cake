import { Schema } from "effect";
import { KEPT, KeptPieces, pieceJoiner } from "../../../src/ipc/transport/socketPieces";

const RpcMessage = Schema.Struct({
  _tag: Schema.String,
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  requestId: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  tag: Schema.optional(Schema.String),
});
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([RpcMessage, Schema.Array(RpcMessage)])),
);

/** Reads what one page and Cake say to each other, over all of the page's connections. */
export function rpcFrames() {
  const kept = new KeptPieces<string>();
  return {
    connection: () => {
      const join = pieceJoiner(kept);
      return {
        fromPage: (frame: string | Buffer) => {
          const text = String(frame);
          return text.startsWith(KEPT) ? [] : [decode(text)].flat();
        },
        /** Empty until the last piece of a large message. */
        fromServer: (frame: string | Buffer) => {
          const text = join(String(frame));
          return text === undefined ? [] : [decode(text)].flat();
        },
      };
    },
  };
}
