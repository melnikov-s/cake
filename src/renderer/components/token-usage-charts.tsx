import { useMemo, useState } from "react";
import type { TokenUsageCell, TokenUsageReport } from "../../contracts/models/token-usage";
import { tokenUsageSeries, type UsageBucket } from "../../utils/token-usage-series";
import { formatCost, formatTokens } from "../lib/usage-format";
import { cn } from "../lib/utils";
import type { UsageMetric } from "./usage-breakdown-list";
import { usageCardClassName } from "./usage-section";

const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const axis = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const hour = (key: number) => `${String(key).padStart(2, "0")}:00`;

export const usageChartsClassName = (today: boolean) =>
  cn("grid min-w-0 grid-cols-1 gap-3", !today && "@2xl:grid-cols-[3fr_2fr]");
export const usageChartAreaClassName = "relative mt-5 mb-6 ml-12 flex h-36 phone:h-28";

export function TokenUsageCharts({
  report,
  cells,
  metric,
  today,
}: {
  report: TokenUsageReport;
  cells: readonly TokenUsageCell[];
  metric: UsageMetric;
  today: boolean;
}) {
  const { since, until } = report;
  const { days, hours, undated } = useMemo(
    () => tokenUsageSeries(cells, since, until),
    [cells, since, until],
  );
  const dated = days.some((day) => day.tokens > 0);
  const priced = days.some((day) => day.tokens > day.unpriced);
  if (!dated || (metric === "cost" && !priced))
    return (
      <p className={cn(usageCardClassName, "px-4 py-8 text-center text-xs text-muted-foreground")}>
        {dated
          ? "No price is known for these tokens."
          : "These tokens have no time, so there is no chart."}
      </p>
    );
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      <div className={usageChartsClassName(today)}>
        {!today && <Chart points={days} metric={metric} daily />}
        <Chart
          points={
            today && days.length === 1
              ? hours.slice(new Date(since).getHours(), new Date(until).getHours() + 1)
              : hours
          }
          metric={metric}
          daily={false}
        />
      </div>
      {undated > 0 && (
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
}: {
  points: UsageBucket[];
  metric: UsageMetric;
  daily: boolean;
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
  const max = peak[metric];
  const step = Math.ceil(points.length / 4);
  const unit = 10 ** Math.floor(Math.log10(max || 1));
  const ceiling = Math.ceil(max / unit) * unit;
  const tick = (level: number) => {
    const n = level * ceiling;
    if (metric === "tokens") return axis.format(n);
    if (n > 0 && n < 0.01) return "<$0.01";
    return "$" + (n > 0 && n < 1 ? n.toFixed(2) : axis.format(n));
  };
  return (
    <section
      aria-label={title}
      className={cn(
        usageCardClassName,
        "p-4 text-xs tabular-nums has-focus-visible:border-ring has-focus-visible:ring-3 has-focus-visible:ring-ring/25",
      )}
    >
      <div className="grid gap-0.5">
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="flex gap-2 whitespace-nowrap text-muted-foreground">
          <span>
            {index === undefined && max > 0 ? "Peak " : ""}
            {label(selected)}
          </span>
          <span className="font-medium text-foreground">{value(selected)}</span>
          {unpriced && <span>{formatTokens(selected.unpriced)} unpriced</span>}
        </p>
      </div>
      <div className={usageChartAreaClassName}>
        {(ceiling === 0 ? [0] : [0, 0.5, 1]).map((level) => (
          <div
            key={level}
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-border"
            style={{ bottom: `${level * 100}%` }}
          >
            <span className="absolute right-full top-0 mr-2 -translate-y-1/2 text-muted-foreground">
              {tick(level)}
            </span>
          </div>
        ))}
        {points.map((point, i) => (
          <div
            key={point.key}
            className={cn(
              "relative flex h-full min-w-0 flex-1 items-end justify-center",
              index === i && "rounded-sm bg-muted/60",
            )}
          >
            <div
              className={cn(
                "w-3/4 max-w-10 rounded-t-[3px] bg-accent transition-opacity",
                index !== undefined && index !== i && "opacity-50",
                point[metric] > 0 && "min-h-px",
              )}
              style={{ height: ceiling ? `${(point[metric] / ceiling) * 100}%` : 0 }}
            />
            {i % step === 0 && (
              <span className="absolute top-full left-1/2 mt-2 -translate-x-1/2 whitespace-nowrap text-muted-foreground">
                {label(point)}
              </span>
            )}
          </div>
        ))}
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
      </div>
    </section>
  );
}
