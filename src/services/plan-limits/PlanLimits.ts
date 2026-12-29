import { Clock, Context, Effect, Layer, Queue } from "effect";
import {
  applyPlanReport,
  planAvailability,
  sessionRefusal,
  type PlanAvailability,
  type PlanOutage,
  type PlanReport,
} from "../../contracts/triggers/plan-limits";
import { PlanLimitStorage } from "../storage/PlanLimitStorage";

/**
 * Which plans ran out, and until when. It only hears what providers answered to the user's own
 * requests, and asks them nothing.
 */
export class PlanLimits extends Context.Service<
  PlanLimits,
  {
    /** Counts at once, so that it is known before the refused turn ends. */
    readonly report: (report: PlanReport) => void;
    readonly outage: (planId: string) => PlanOutage | undefined;
    readonly sessionRefusal: (sessionId: string) => ReturnType<typeof sessionRefusal>;
    readonly availability: (planId: string, now: number, modelId?: string) => PlanAvailability;
  }
>()("cake/services/plan-limits/PlanLimits") {
  static readonly layer = Layer.effect(
    PlanLimits,
    Effect.gen(function* () {
      const storage = yield* PlanLimitStorage;
      const clock = yield* Clock.Clock;
      const changes = yield* Queue.sliding<PlanOutage>(1);
      const outages = new Map<string, PlanOutage>();
      const saved = yield* storage.load().pipe(
        // Only what a provider will say again is lost.
        Effect.catch((error) =>
          Effect.logWarning("Could not read saved plan limits", error).pipe(
            Effect.as<readonly PlanOutage[]>([]),
          ),
        ),
      );
      for (const outage of saved) outages.set(outage.planId, outage);
      yield* Queue.take(changes).pipe(
        Effect.tap((outage) =>
          Effect.logInfo("Plan limit changed").pipe(
            Effect.annotateLogs({
              planId: outage.planId,
              outageId: outage.id,
              limits: JSON.stringify(outage.limits),
            }),
          ),
        ),
        Effect.andThen(() => storage.save([...outages.values()])),
        Effect.catch((error) => Effect.logError("Could not save plan limits", error)),
        Effect.forever,
        Effect.forkScoped,
      );
      return PlanLimits.of({
        report: (report) => {
          const previous = outages.get(report.planId);
          const now = clock.currentTimeMillisUnsafe();
          const next = applyPlanReport(previous, report, now, () => crypto.randomUUID());
          if (!next || next === previous) return;
          outages.set(report.planId, next);
          Queue.offerUnsafe(changes, next);
        },
        outage: (planId) => outages.get(planId),
        sessionRefusal: (sessionId) => sessionRefusal(outages.values(), sessionId),
        availability: (planId, now, modelId) => planAvailability(outages.get(planId), now, modelId),
      });
    }),
  );
}
