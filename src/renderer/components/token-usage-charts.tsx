import { useMemo, useState } from "react";
import type { TokenUsageCell, TokenUsagePeriod } from "../../contracts/models/token-usage";
import { axisStep, tokenUsageSeries, type UsageBucket } from "../../utils/token-usage-series";
import { formatCost, formatTokens } from "../lib/usage-format";
import { cn } from "../lib/utils";
import type { UsageMetric } from "../stores/TokenUsageStore";
import { PendingValue } from "./ui/pending-value";
import { UsageSection } from "./usage-section";

const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const axis = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const hour = (key: number) => `${String(key).padStart(2, "0")}:00`;
const noCells: readonly TokenUsageCell[] = [];
const lines = [0, 1, 2, 3, 4];

/** Usage by day and by hour. Without cells yet, the same axes with empty tracks. */
export function TokenUsageCharts({
  cells,
  metric,
  range: { period, since, until },
}: {
  cells: readonly TokenUsageCell[] | undefined;
  metric: UsageMetric;
  range: { period: TokenUsagePeriod; since: number; until: number };
}) {
  const { days, hours, undated } = useMemo(
    () => tokenUsageSeries(cells ?? noCells, since, until),
    [cells, since, until],
  );
  const today = period === "today";
  const dated = days.some((day) => day.tokens > 0);
  const priced = days.some((day) => day.tokens > day.unpriced);
  const note = !cells
    ? undefined
    : !dated
      ? "These tokens have no time."
      : metric === "cost" && !priced
        ? "No price is known for these tokens."
        : undefined;
  const chart = { metric, pending: !cells, note };
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      <div
        className={cn("grid min-w-0 grid-cols-1 gap-4", !today && "@5xl/usage:grid-cols-[3fr_2fr]")}
      >
        {!today && <Chart {...chart} points={days} daily />}
        <Chart
          {...chart}
          points={
            today && days.length === 1
              ? hours.slice(new Date(since).getHours(), new Date(until).getHours() + 1)
              : hours
          }
          daily={false}
        />
      </div>
      {dated && undated > 0 && (
        <p className="text-xs text-muted-foreground">
          The charts leave out {formatTokens(undated)} tokens without a time.
        </p>
      )}
    </div>
  );
}

function Chart({
  points,
  metric,
  daily,
  pending,
  note,
}: {
  points: UsageBucket[];
  metric: UsageMetric;
  daily: boolean;
  pending: boolean;
  /** Why there is nothing to draw. */
  note: string | undefined;
}) {
  const [index, setIndex] = useState<number>();
  const peak = points.reduce((a, b) => (a[metric] >= b[metric] ? a : b));
  const selected = points[index ?? -1] ?? peak;
  const title = daily ? "By day" : "By time of day";
  const label = (point: UsageBucket) => (daily ? date.format(point.key) : hour(point.key));
  const value = (point: UsageBucket) =>
    metric === "tokens"
      ? `${formatTokens(point.tokens)} tokens`
      : point.unpriced > 0 && point.tokens === point.unpriced
        ? "Cost unknown"
        : formatCost(point.cost);
  const unpriced = metric === "cost" && selected.unpriced > 0 && selected.cost > 0;
  const step = axisStep(peak[metric], metric === "tokens" ? 1 : 0.01);
  const ceiling = step * 4;
  const tick = (amount: number) =>
    metric === "tokens"
      ? axis.format(amount)
      : "$" + (amount < 100 && amount % 1 ? amount.toFixed(2) : axis.format(amount));
  // Every label where the chart is wide enough, otherwise about four.
  const often = Math.ceil(points.length / 12);
  const seldom = often * Math.ceil(points.length / often / 4);
  const shown = !pending && note === undefined;
  return (
    <UsageSection
      title={title}
      className="@container/chart text-xs tabular-nums has-focus-visible:border-ring has-focus-visible:ring-3 has-focus-visible:ring-ring/25"
      actions={
        <p className="flex items-baseline gap-2 whitespace-nowrap text-muted-foreground @max-[22rem]/chart:w-full">
          {note ?? (
            <>
              <span>
                {index === undefined && "Peak "}
                <PendingValue className="w-12">
                  {pending ? undefined : label(selected)}
                </PendingValue>
              </span>
              <span className="font-medium text-foreground">
                <PendingValue className="w-14">
                  {pending ? undefined : value(selected)}
                </PendingValue>
              </span>
              {unpriced && <span>{formatTokens(selected.unpriced)} unpriced</span>}
            </>
          )}
        </p>
      }
    >
      <div className="relative mt-5 mb-7 ml-12 flex h-44 @5xl/usage:h-56 phone:h-36">
        {lines.map((line) => (
          <div
            key={line}
            className="pointer-events-none absolute inset-x-0 border-t border-border/70"
            style={{ bottom: `${line * 25}%` }}
          >
            <span className="absolute top-0 right-full mr-3 flex h-5 -translate-y-1/2 items-center text-muted-foreground">
              {line === 0
                ? tick(0)
                : note === undefined && (
                    <PendingValue className="w-7">
                      {pending ? undefined : tick(line * step)}
                    </PendingValue>
                  )}
            </span>
          </div>
        ))}
        {points.map((point, i) => (
          <div
            key={i}
            className={cn(
              "relative flex h-full min-w-0 flex-1 items-end justify-center",
              index === i && "rounded-sm bg-muted/60",
            )}
          >
            <div className="absolute inset-y-0 w-3/4 max-w-20 rounded-t-[3px] bg-foreground/3" />
            <div
              data-slot="chart-bar"
              className={cn(
                "relative w-3/4 max-w-20 rounded-t-[3px] bg-accent transition-[height,opacity] duration-[700ms,150ms] ease-out motion-reduce:transition-none",
                index !== undefined && index !== i && "opacity-50",
                shown && point[metric] > 0 && "min-h-px",
              )}
              style={{ height: shown ? `${(point[metric] / ceiling) * 100}%` : 0 }}
            />
            {i % often === 0 && (
              <span
                className={cn(
                  "absolute top-full left-1/2 mt-2 -translate-x-1/2 whitespace-nowrap text-muted-foreground",
                  i % seldom !== 0 && "hidden @2xl/chart:inline",
                )}
              >
                {label(point)}
              </span>
            )}
          </div>
        ))}
        {shown && (
          <input
            type="range"
            aria-label={title}
            aria-valuetext={`${label(selected)}, ${value(selected)}${unpriced ? `, without ${formatTokens(selected.unpriced)} tokens of unknown price` : ""}`}
            min={0}
            max={points.length - 1}
            value={points.indexOf(selected)}
            onChange={(event) => setIndex(event.target.valueAsNumber)}
            onPointerMove={(event) => {
              const { left, width } = event.currentTarget.getBoundingClientRect();
              setIndex(
                Math.max(
                  0,
                  Math.min(
                    points.length - 1,
                    Math.floor(((event.clientX - left) * points.length) / width),
                  ),
                ),
              );
            }}
            onPointerLeave={(event) => {
              if (event.pointerType === "mouse" && !event.currentTarget.matches(":focus-visible"))
                setIndex(undefined);
            }}
            onBlur={() => setIndex(undefined)}
            className="absolute inset-0 size-full cursor-crosshair opacity-0"
          />
        )}
      </div>
    </UsageSection>
  );
}
