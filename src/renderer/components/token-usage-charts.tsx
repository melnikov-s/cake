import { useMemo, useState } from "react";
import type { TokenUsageCell, TokenUsageReport } from "../../contracts/models/token-usage";
import { tokenUsageSeries, type UsageBucket } from "../../utils/token-usage-series";
import { cn } from "../lib/utils";

const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const time = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const hour = (key: number) => `${String(key).padStart(2, "0")}:00`;
type Metric = "cost" | "tokens";

export function TokenUsageCharts({
  report,
  cells,
  metric,
  today,
}: {
  report: TokenUsageReport;
  cells: readonly TokenUsageCell[];
  metric: Metric;
  today: boolean;
}) {
  const { since, until } = report;
  const { days, hours, undated } = useMemo(
    () => tokenUsageSeries(cells, since, until),
    [cells, since, until],
  );
  const dated = days.some((day) => day.tokens > 0);
  const priced = days.some((day) => day.tokens > day.unpriced);
  if (!dated)
    return <p className="text-muted-foreground">No timestamps available for these tokens.</p>;
  return (
    <div className="@container grid min-w-0 grid-cols-1 gap-2">
      {metric === "cost" && !priced ? (
        <p>No prices available for dated tokens.</p>
      ) : (
        <div className={cn("grid grid-cols-1 gap-3", !today && "@2xl:grid-cols-[1.45fr_1fr]")}>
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
      )}
      <p className="text-muted-foreground">
        {time.format(since)} – {time.format(until)} · Local time · Saved sessions
        {undated > 0 &&
          ` · ${compact.format(undated)} tokens without timestamps excluded from charts`}
      </p>
    </div>
  );
}

function Chart({
  points,
  metric,
  daily,
}: {
  points: UsageBucket[];
  metric: Metric;
  daily: boolean;
}) {
  const [index, setIndex] = useState<number>();
  const peak = points.reduce((a, b) => (a[metric] >= b[metric] ? a : b));
  const selected = points[index ?? -1] ?? peak;
  const title = daily ? "Daily usage" : "Time of day";
  const label = (point: UsageBucket) => (daily ? date.format(point.key) : hour(point.key));
  const value = (point: UsageBucket) =>
    metric === "tokens"
      ? `${point.tokens.toLocaleString()} tokens`
      : point.unpriced > 0 && point.tokens === point.unpriced
        ? "Cost unknown"
        : `${point.cost > 0 && point.cost < 0.005 ? "<$0.01" : "$" + point.cost.toFixed(2)}${point.unpriced ? " partial" : ""}`;
  const max = peak[metric];
  const step = Math.ceil(points.length / 4);
  const unit = 10 ** Math.floor(Math.log10(max || 1));
  const ceiling = Math.ceil(max / unit) * unit;
  const tick = (level: number) => {
    const n = level * ceiling;
    if (metric === "tokens") return compact.format(n);
    if (n > 0 && n < 0.01) return "<$0.01";
    return "$" + (n > 0 && n < 1 ? n.toFixed(2) : compact.format(n));
  };
  return (
    <section
      aria-label={title}
      className="min-w-0 rounded-xl border border-border bg-card p-4 tabular-nums has-focus-visible:ring-2 has-focus-visible:ring-ring"
    >
      <div className="grid gap-0.5">
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-muted-foreground">
          {index === undefined && max > 0 ? "Peak · " : ""}
          {label(selected)} ·{" "}
          <strong className="font-medium text-foreground">{value(selected)}</strong>
        </p>
      </div>
      <div className="relative mt-5 mb-6 ml-12 flex h-36 phone:h-24">
        {(ceiling === 0 ? [0] : [0, 0.5, 1]).map((level) => (
          <div
            key={level}
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-border"
            style={{ bottom: `${level * 100}%` }}
          >
            <span className="absolute right-full top-0 mr-2 -translate-y-1/2 text-[11px] text-muted-foreground">
              {tick(level)}
            </span>
          </div>
        ))}
        {points.map((point, i) => (
          <div
            key={point.key}
            className={cn(
              "relative flex h-full min-w-0 flex-1 items-end justify-center",
              index === i && "bg-muted/60",
            )}
          >
            <div
              className={cn(
                "w-3/4 max-w-10 rounded-t-[3px]",
                daily ? "bg-accent" : "bg-success",
                point !== selected && "opacity-60",
                point[metric] > 0 && "min-h-px",
              )}
              style={{ height: ceiling ? `${(point[metric] / ceiling) * 100}%` : 0 }}
            />
            {i % step === 0 && (
              <span
                className={cn(
                  "absolute top-full mt-2 whitespace-nowrap text-[11px] text-muted-foreground",
                  i === 0 && "left-0",
                  i > 0 && i === points.length - 1 && "right-0",
                )}
              >
                {label(point)}
              </span>
            )}
          </div>
        ))}
        <input
          type="range"
          aria-label={title}
          aria-valuetext={`${label(selected)} · ${value(selected)}`}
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
