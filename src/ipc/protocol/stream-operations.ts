import type { Schema } from "effect";
import { isStreamSchema } from "effect/rpc/RpcSchema";

/** The requests that stay open for as long as someone watches. */
export const streamOperations = (group: {
  readonly requests: ReadonlyMap<string, { readonly successSchema: Schema.Constraint }>;
}): ReadonlySet<string> =>
  new Set(
    Array.from(group.requests)
      .filter(([, rpc]) => isStreamSchema(rpc.successSchema))
      .map(([tag]) => tag),
  );
