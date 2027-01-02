import type { MissingTokenUsage } from "../../contracts/models/token-usage";
import { type TokenUsageSum, totalTokens } from "../../utils/token-usage-breakdown";
import { formatCost, formatTokens } from "../lib/usage-format";
import { cn } from "../lib/utils";
import type { UsageMetric } from "../stores/TokenUsageStore";
import { HelpTip } from "./ui/help-tip";
import { LoadingState } from "./ui/loading-state";
import { PendingValue } from "./ui/pending-value";
import { describedTooltip } from "./ui/tooltip";

const time = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** The totals of a period, with what they cover and leave out. */
export function TokenUsageTotals({
  range,
  total,
  metric,
  missing,
  pending,
}: {
  range: { since: number; until: number };
  /** Absent while it is read, and when nothing was used. */
  total: TokenUsageSum | undefined;
  metric: UsageMetric;
  missing: readonly MissingTokenUsage[];
  pending: boolean;
}) {
  const count = total && totalTokens(total.tokens);
  const cost = {
    label: "Cost",
    value: total && (total.costUsd === undefined ? "Unknown" : formatCost(total.costUsd)),
    title: undefined,
    width: "w-[6ch]",
  };
  const all = {
    label: "Total tokens",
    value: count === undefined ? undefined : formatTokens(count),
    title: count?.toLocaleString("en-US"),
    width: "w-[5ch]",
  };
  const figures = [
    ...(metric === "cost" ? [cost, all] : [all, cost]),
    {
      label: "Sessions",
      value: total?.sessions.toLocaleString("en-US"),
      title: undefined,
      width: "w-[2ch]",
    },
  ];
  const shown = pending || total !== undefined;
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-12 gap-y-3">
      {shown && (
        <dl className="grid grid-flow-col grid-rows-[auto_auto] justify-start gap-x-6 tabular-nums phone:gap-x-4">
          {figures.map(({ label, value, title, width }, index) => (
            <div key={label} className="row-span-2 grid min-w-20 grid-rows-subgrid phone:min-w-0">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd
                {...describedTooltip(title)}
                className={cn(
                  "self-baseline font-semibold tracking-tight",
                  index === 0
                    ? "min-w-[4.9em] text-5xl phone:min-w-[4.1em] phone:text-4xl"
                    : "min-w-[4em] text-2xl text-foreground/85 phone:min-w-0 phone:text-xl",
                )}
              >
                <PendingValue className={width}>{value}</PendingValue>
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div
        className={cn(
          "grid text-xs text-muted-foreground tabular-nums",
          shown && "@5xl/usage:justify-items-end @5xl/usage:text-right",
        )}
      >
        <div className="flex h-6 items-center gap-1">
          {pending ? (
            <LoadingState label="Reading saved sessions" />
          ) : (
            <>
              {time.format(range.since)} – {time.format(range.until)}
              <HelpTip
                subject="these numbers"
                text="Counts the sessions saved on this computer. Times are local."
                className="-my-1"
              />
            </>
          )}
        </div>
        {shown && (
          <>
            <p>The cost is an estimate at API prices, not what you paid.</p>
            <p className="min-h-[1lh]">
              {total &&
                total.unpricedTokens > 0 &&
                `It leaves out ${formatTokens(total.unpricedTokens)} tokens without a known price.`}
            </p>
          </>
        )}
        {missing.length > 0 && (
          <ul className="select-text">
            {missing.map(({ name, reason }) => (
              <li key={name} className="break-words">
                {name} is not included. {reason}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
