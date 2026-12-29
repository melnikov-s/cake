import { useEffect, useState } from "react";
import { observer } from "r-state-tree/react";
import type { PlanUsageStore } from "../stores/PlanUsageStore";
import { PlanLimitsCard } from "./plan-limits-card";
import { PlanResetsChart } from "./plan-resets-chart";
import { Callout } from "./ui/callout";
import { LoadingSpinner } from "./ui/loading-state";
import { AfterLoadingDelay } from "./ui/skeleton";

/** How much of each plan is used. Every agent fills its own card when it answers. */
export const PlanLimitsPanel = observer(function PlanLimitsPanel({
  store,
}: {
  store: PlanUsageStore;
}) {
  // Ages and countdowns move on while nothing else changes.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const now = Date.now();
  const { entries, error, loading } = store;
  const resets = entries.some(
    ({ usage, limits }) => !usage || limits.some(({ resetsAt }) => resetsAt !== undefined),
  );
  return (
    <div className="grid grid-cols-1 gap-4">
      {error && <Callout variant="error">{error}</Callout>}
      {entries.map((entry) => (
        <PlanLimitsCard key={entry.id} entry={entry} now={now} />
      ))}
      {resets && <PlanResetsChart entries={entries} now={now} />}
      {!entries.length &&
        !error &&
        (loading ? (
          <AfterLoadingDelay>
            <LoadingSpinner label="Reading plan usage" />
          </AfterLoadingDelay>
        ) : (
          <p className="text-xs text-muted-foreground">No plan limits to show.</p>
        ))}
    </div>
  );
});
