import { Cache, Clock, Context, Effect, Layer, Schema } from "effect";
import {
  PlanLimit,
  type PlanUsage,
  type PlanUsageRequest,
} from "../../contracts/models/plan-usage";
import { IntegrationRegistry } from "./IntegrationRegistry";

/** A read starts another program and asks its provider, so looking twice asks once. */
const reusedFor = "2 minutes";
const readTimeout = "90 seconds";
const none: PlanUsage = { status: "none" };
const decode = Schema.decodeUnknownEffect(Schema.Array(PlanLimit));

/** How much of a plan is used, by the integration that runs on it. Only read when asked. */
export class PlanUsages extends Context.Service<
  PlanUsages,
  { readonly read: (request: PlanUsageRequest) => Effect.Effect<PlanUsage> }
>()("cake/services/integrations/PlanUsages") {
  static readonly layer = Layer.effect(
    PlanUsages,
    Effect.gen(function* () {
      const registry = yield* IntegrationRegistry;
      const ask = Effect.fn("PlanUsages.ask")(function* (id: string) {
        const read = (yield* registry.get(id)).planUsage;
        const limits = read && (yield* Effect.tryPromise((signal) => read({ signal })));
        const readAt = yield* Clock.currentTimeMillis;
        if (!limits) return none;
        return { status: "read", readAt, limits: yield* decode(limits) } satisfies PlanUsage;
      });
      const unavailable = (reason: string) =>
        Effect.map(Clock.currentTimeMillis, (readAt): PlanUsage => ({
          status: "unavailable",
          readAt,
          reason,
        }));
      // A failure is reused as well: a provider that refuses must not be asked on every look.
      const answers = yield* Cache.make({
        capacity: 32,
        timeToLive: reusedFor,
        lookup: (id: string) =>
          ask(id).pipe(
            Effect.timeout(readTimeout),
            Effect.catchTags({
              IntegrationUnavailable: () => Effect.succeed(none),
              TimeoutError: () => unavailable("Reading plan usage took too long."),
              SchemaError: () => unavailable("The provider’s answer has an unknown format."),
              UnknownError: ({ cause }) =>
                unavailable(cause instanceof Error ? cause.message : String(cause)),
            }),
          ),
      });
      return PlanUsages.of({
        read: Effect.fn("PlanUsages.read")(function* ({ id, refresh }) {
          // An answer must not outlive its integration.
          if (!(yield* registry.has(id))) return none;
          return yield* refresh ? Cache.refresh(answers, id) : Cache.get(answers, id);
        }),
      });
    }),
  );
}
