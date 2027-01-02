import type { CSSProperties } from "react";
import { planResets, resetDays } from "../../utils/plan-resets";
import type { PlanLimit } from "../../contracts/models/plan-usage";
import { cn } from "../lib/utils";
import type { PlanUsageStore } from "../stores/PlanUsageStore";
import { agentColumnClassName, limitTone } from "./plan-limits-card";
import type { MeterTone } from "./ui/meter";
import { UsageSection } from "./usage-section";

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const dayOfMonth = new Intl.DateTimeFormat(undefined, { day: "numeric" });
/** Labels closer together than this share of the week would hide each other. */
const shared = 0.08;
const dots = {
  accent: "bg-accent",
  warning: "bg-warning",
  destructive: "bg-destructive",
} satisfies Record<MeterTone, string>;

const placed = (
  position: number,
  room = 0,
): CSSProperties & { "--at": string; "--room": string } => ({
  "--at": `${position * 100}%`,
  "--room": `${room * 100}%`,
});
const nameOf = ({ name, scope }: PlanLimit) => [name, scope].filter(Boolean).join(" ");

/** When each limit is back, on one line for each agent and one axis for the next seven days. */
export function PlanResetsChart({
  entries,
  now,
}: {
  entries: PlanUsageStore["entries"];
  now: number;
}) {
  const days = resetDays(now);
  return (
    <UsageSection title="Next resets" className="p-6">
      <div className="mt-2 grid text-xs">
        <div
          aria-hidden="true"
          className={cn("grid grid-cols-1 gap-x-8 text-muted-foreground", agentColumnClassName)}
        >
          <div className="relative h-7 @4xl/usage:col-start-2">
            {days.map(({ at, position }, index) => {
              const width = (days[index + 1]?.position ?? 1) - position;
              return (
                <span
                  key={at}
                  className={cn(
                    "absolute left-(--at) truncate pl-2 tabular-nums first:pl-0",
                    width < 0.045 ? "hidden" : width < 0.13 && "@max-2xl/usage:hidden",
                  )}
                  style={{ ...placed(position), width: `${width * 100}%` }}
                >
                  {index === 0 ? "Today" : weekday.format(at)}
                  {index > 0 && (
                    <span className="@max-2xl/usage:hidden"> {dayOfMonth.format(at)}</span>
                  )}
                </span>
              );
            })}
          </div>
        </div>
        {entries.map(({ id, name, usage }) => (
          <div
            key={id}
            className={cn(
              "grid grid-cols-1 items-center gap-x-8 border-t border-border/60",
              agentColumnClassName,
            )}
          >
            <p className="truncate font-medium @max-4xl/usage:pt-2">{name}</p>
            <div className="relative h-12">
              {days.slice(1).map(({ at, position }) => (
                <span
                  key={at}
                  aria-hidden="true"
                  className="absolute inset-y-0 left-(--at) border-l border-border/60"
                  style={placed(position)}
                />
              ))}
              <span
                aria-hidden="true"
                className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-foreground/10"
              />
              <Resets limits={usage?.status === "read" ? usage.limits : []} now={now} />
            </div>
          </div>
        ))}
      </div>
    </UsageSection>
  );
}

function Resets({ limits, now }: { limits: readonly PlanLimit[]; now: number }) {
  const resets = planResets(limits, now, shared);
  return (
    <ul className="contents">
      {resets.map(({ position, limits: together }, index) => {
        const last = position > 0.8;
        const start = resets[index - 1]?.position ?? 0;
        const end = resets[index + 1]?.position ?? 1;
        const room = last ? position - start : end - position;
        const tone = limitTone(Math.max(...together.map(({ usedPercent }) => usedPercent)));
        const label = together.map(nameOf).join(", ");
        return (
          <li
            key={index}
            data-tooltip={label}
            className={cn(
              "absolute top-1/2 left-(--at) -ml-1.5 flex max-w-(--room) -translate-y-1/2 items-center gap-1.5 motion-safe:animate-fade-in",
              last &&
                "-translate-x-full flex-row-reverse [&>span:last-child]:pr-0 [&>span:last-child]:pl-2",
            )}
            style={placed(position, room)}
          >
            <span aria-hidden="true" className={cn("size-3 shrink-0 rounded-full", dots[tone])} />
            <span className="min-w-0 truncate bg-card pr-2">{label}</span>
          </li>
        );
      })}
    </ul>
  );
}
