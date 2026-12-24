import { DateTime, Effect, Option } from "effect";
import type { ChatClock } from "../../contracts/cake-chats/chat-memory-prompt";
import { ChatMemoryError } from "../../contracts/cake-chats/chat-memory";
import type { MemoryPeriod } from "../../contracts/cake-chats/chat-memory-operations";

const fail = (message: string) => new ChatMemoryError({ operation: "period", message });
const DAY = 86_400_000;

const nextDate = (date: string) =>
  new Date(Date.parse(`${date}T00:00Z`) + DAY).toISOString().slice(0, 10);

/** The instant a wall clock in the user's time zone shows this. If a clock change skips it, the
 * first moment after the gap; if a clock change repeats it, the first of the two. */
const instant = Effect.fnUntraced(function* (date: string, time: string, timeZone: string) {
  const wall = Date.parse(`${date}T${time}Z`);
  // `Date` can read 30 February as 2 March.
  if (Number.isNaN(wall) || new Date(wall).toISOString().slice(0, 10) !== date)
    return yield* fail(`${date}T${time} is not a real date`);
  const zoned = DateTime.makeZoned(wall, {
    timeZone,
    adjustForTimeZone: true,
    disambiguation: "compatible",
  });
  if (Option.isNone(zoned)) return yield* fail(`Unknown time zone ${timeZone}`);
  return DateTime.toEpochMillis(zoned.value);
});

/** Turns local days into instants. A day can last 23 or 25 hours. */
export const resolvePeriod = Effect.fn("ChatMemory.resolvePeriod")(function* (
  { on, from, to }: MemoryPeriod,
  { now, timeZone }: ChatClock,
) {
  if (on === undefined && from === undefined && to === undefined) return undefined;
  if (on !== undefined && (from !== undefined || to !== undefined))
    return yield* fail("Pass either on, or from and to");
  const today = DateTime.makeZoned(now, { timeZone });
  if (Option.isNone(today)) return yield* fail(`Unknown time zone ${timeZone}`);
  const calendar = (day: string) => {
    const date = DateTime.formatIsoDate(today.value);
    if (day === "today") return date;
    return day === "yesterday"
      ? new Date(Date.parse(`${date}T00:00Z`) - DAY).toISOString().slice(0, 10)
      : day;
  };
  const boundary = Effect.fnUntraced(function* (value: string, end: boolean) {
    const [day = "", time] = value.split("T");
    const date = calendar(day);
    if (time) return yield* instant(date, time, timeZone);
    // Check the day itself, so that the error names what was asked for.
    const start = yield* instant(date, "00:00", timeZone);
    return end ? yield* instant(nextDate(date), "00:00", timeZone) : start;
  });
  const first = on ?? from;
  const last = on ?? to;
  const period = {
    from: first === undefined ? 0 : yield* boundary(first, false),
    to: last === undefined ? Number.MAX_SAFE_INTEGER : yield* boundary(last, true),
  };
  if (period.from >= period.to) return yield* fail("The period ends before it starts");
  return period;
});
