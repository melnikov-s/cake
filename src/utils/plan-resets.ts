import type { PlanLimit } from "../contracts/models/plan-usage";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
/** The longest common limit is a week, so every one of its resets fits. */
const shownDays = 7;

/** Such as "in 58 min", "in 3 hr" or "in 3 days 8 hr". */
export function formatTimeUntil(at: number, now: number) {
  const minutes = Math.ceil((at - now) / minute);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 24 * 60) {
    const rest = minutes % 60;
    return `in ${Math.floor(minutes / 60)} hr${rest ? ` ${rest} min` : ""}`;
  }
  const hours = Math.round(minutes / 60);
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return `in ${days} ${days === 1 ? "day" : "days"}${rest ? ` ${rest} hr` : ""}`;
}

/** Each day from now until a week later, with its place from 0 to 1. The first one began earlier. */
export function resetDays(now: number) {
  const days = [{ at: now, position: 0 }];
  const midnight = new Date(now);
  for (;;) {
    midnight.setHours(24, 0, 0, 0);
    const position = (midnight.getTime() - now) / (shownDays * day);
    if (position >= 1) return days;
    days.push({ at: midnight.getTime(), position });
  }
}

export interface PlanReset {
  readonly position: number;
  readonly limits: readonly PlanLimit[];
}

/** Resets in order, with those closer together than `gap` as one. A later one stays at the end. */
export function planResets(limits: readonly PlanLimit[], now: number, gap: number): PlanReset[] {
  const placed = limits
    .flatMap((limit) => {
      const at = limit.resetsAt === undefined ? Number.NaN : Date.parse(limit.resetsAt);
      return at > now ? [{ limit, position: Math.min(1, (at - now) / (shownDays * day)) }] : [];
    })
    .toSorted((left, right) => left.position - right.position);
  const resets: { position: number; limits: PlanLimit[] }[] = [];
  for (const { limit, position } of placed) {
    const last = resets.at(-1);
    if (last && position - last.position < gap) last.limits.push(limit);
    else resets.push({ position, limits: [limit] });
  }
  return resets;
}
