import { Result, Schema, Struct } from "effect";
import type { FromClientEncoded, FromServerEncoded } from "effect/rpc/RpcMessage";

const requestId = Schema.Union([Schema.String, Schema.Number]);
const headers = Schema.Array(Schema.Tuple([Schema.String, Schema.String]));

const request = Schema.Struct({
  _tag: Schema.Literal("Request"),
  id: requestId,
  tag: Schema.String,
  payload: Schema.Unknown,
  headers,
  isNotification: Schema.optional(Schema.Literal(true)),
  traceId: Schema.optional(Schema.String),
  spanId: Schema.optional(Schema.String),
  sampled: Schema.optional(Schema.Boolean),
});

const FromRendererRpcMessage = Schema.Union([
  request,
  Schema.Struct({ _tag: Schema.Literal("Ack"), requestId }),
  Schema.Struct({ _tag: Schema.Literal("Interrupt"), requestId }),
  Schema.Struct({ _tag: Schema.Literal("Eof") }),
  Schema.Struct({ _tag: Schema.Literal("Ping") }),
]);

const FromMainRpcMessage = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal("Chunk"),
    requestId,
    values: Schema.NonEmptyArray(Schema.Unknown),
  }),
  Schema.Struct({ _tag: Schema.Literal("Exit"), requestId, exit: Schema.Unknown }),
  Schema.Struct({ _tag: Schema.Literal("Defect"), defect: Schema.Unknown }),
  Schema.Struct({ _tag: Schema.Literal("Pong") }),
]);

const decodeRendererMessage = Schema.decodeUnknownResult(FromRendererRpcMessage);
const decodeMainMessage = Schema.decodeUnknownResult(FromMainRpcMessage);

/** Trace IDs from a client end up in Cake's log. Anything but Effect's own format is dropped. */
const isTraceContext = (traceId: string | undefined, spanId: string | undefined) =>
  /^[0-9a-f]{32}$/.test(traceId ?? "") && /^[0-9a-f]{16}$/.test(spanId ?? "");

export const parseRendererRpcMessage = (input: unknown) =>
  decodeRendererMessage(input).pipe(
    Result.map((decoded) => {
      const message =
        decoded._tag === "Request" && !isTraceContext(decoded.traceId, decoded.spanId)
          ? Struct.omit(decoded, ["traceId", "spanId", "sampled"])
          : decoded;
      // SAFETY: Effect's internal RpcMessage types do not export Schemas; the
      // mirror Schema above has validated every encoded client field.
      return message as FromClientEncoded;
    }),
  );

export const parseMainRpcMessage = (input: unknown) =>
  decodeMainMessage(input).pipe(
    Result.map((message) => {
      // SAFETY: Effect's internal RpcMessage types do not export Schemas; the
      // mirror Schema above has validated every encoded server field.
      return message as FromServerEncoded;
    }),
  );

export interface ElectronRpcTransport {
  readonly send: (message: FromClientEncoded) => void;
  readonly subscribe: (listener: (message: unknown) => void) => () => void;
}
