import { Effect, Layer } from "effect";
import type { PlanOutage } from "../../../src/contracts/triggers/plan-limits";
import {
  IntegrationRegistry,
  IntegrationUnavailable,
} from "../../../src/services/integrations/IntegrationRegistry";
import { PlanUsages } from "../../../src/services/integrations/PlanUsages";
import { PlanLimits } from "../../../src/services/plan-limits/PlanLimits";
import { PlanLimitStorage } from "../../../src/services/storage/PlanLimitStorage";

/** The real plan limits, kept in memory. */
export const planLimitsTestLayer = (saved: PlanOutage[] = []) =>
  PlanLimits.layer.pipe(
    Layer.provide(
      Layer.succeed(PlanLimitStorage, {
        load: () => Effect.sync(() => [...saved]),
        save: (plans) => Effect.sync(() => void saved.splice(0, saved.length, ...plans)),
      }),
    ),
  );

/** What triggers need, for tests of something else. */
export const TriggerTestLive = Layer.mergeAll(
  Layer.suspend(() => planLimitsTestLayer()),
  Layer.mock(PlanUsages, { read: () => Effect.succeed({ status: "none" }) }),
  Layer.mock(IntegrationRegistry, {
    list: () => Effect.succeed([]),
    get: (integration = "pi") =>
      Effect.fail(new IntegrationUnavailable({ integration, message: "Unknown" })),
  }),
);
