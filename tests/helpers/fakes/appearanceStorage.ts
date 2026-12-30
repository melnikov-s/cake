import { Effect, Layer, SubscriptionRef } from "effect";
import {
  changeAppearance,
  emptyAppearance,
  type CakeAppearance,
} from "../../../src/contracts/application/appearance";
import { AppearanceStorage } from "../../../src/services/storage/AppearanceStorage";

/** Cake's appearance in memory. Nothing from an earlier build is taken over. */
export const fakeAppearanceStorage = () =>
  Layer.effect(
    AppearanceStorage,
    Effect.gen(function* () {
      const projection = yield* SubscriptionRef.make<CakeAppearance>({
        revision: 0,
        appearance: emptyAppearance,
      });
      return AppearanceStorage.of({
        importEarlier: () => Effect.void,
        current: () => SubscriptionRef.get(projection),
        changes: () => SubscriptionRef.changes(projection),
        change: (change) =>
          SubscriptionRef.updateAndGet(projection, ({ revision, appearance }) => ({
            revision: revision + 1,
            appearance: changeAppearance(appearance, change),
          })),
      });
    }),
  );
