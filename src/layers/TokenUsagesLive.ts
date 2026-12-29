import { Clock, Effect, Layer, Semaphore } from "effect";
import type { TokenUsagePeriod, TokenUsageReport } from "../contracts/models/token-usage";
import { readTokenUsage } from "../domain/model-preferences/token-usage";
import { TokenUsages } from "../services/integrations/TokenUsages";
import { startOfPeriod } from "../utils/token-usage-period";

/** Agents ask for one breakdown after another, and a window can be closed and opened again. */
const reusedFor = 2 * 60_000;

export const TokenUsagesLive = Layer.effect(
  TokenUsages,
  Effect.gen(function* () {
    const services = yield* Effect.context<Effect.Services<ReturnType<typeof readTokenUsage>>>();
    const oneScan = yield* Semaphore.make(1);
    const recent = new Map<TokenUsagePeriod, TokenUsageReport>();
    return TokenUsages.of({
      read: Effect.fn("TokenUsages.read")(function* ({ period, refresh }) {
        const askedAt = yield* Clock.currentTimeMillis;
        const scan = Effect.gen(function* () {
          // A refresh, too, takes what another window got while this one waited.
          const known = recent.get(period);
          if (known && known.until >= (refresh ? askedAt : askedAt - reusedFor)) return known;
          const until = yield* Clock.currentTimeMillis;
          const report = yield* readTokenUsage({ since: startOfPeriod(period, until), until }).pipe(
            Effect.provide(services),
          );
          recent.set(period, report);
          return report;
        });
        return yield* oneScan.withPermit(scan);
      }),
    });
  }),
);
