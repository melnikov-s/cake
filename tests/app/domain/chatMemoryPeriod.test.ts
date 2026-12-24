import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { resolvePeriod } from "../../../src/domain/cake-chats/chatMemoryPeriod";

const HOUR = 3_600_000;
const at = (value: string) => Date.parse(value);

describe("chat memory periods", () => {
  it.effect("takes yesterday from the user's time zone, not from UTC", () =>
    Effect.gen(function* () {
      // Still 23 December in New York, already the 24th in UTC and in Tokyo.
      const now = at("2026-12-24T03:05:00Z");
      expect(
        yield* resolvePeriod({ on: "yesterday" }, { now, timeZone: "America/New_York" }),
      ).toEqual({ from: at("2026-12-22T00:00:00-05:00"), to: at("2026-12-23T00:00:00-05:00") });
      expect(yield* resolvePeriod({ on: "yesterday" }, { now, timeZone: "Asia/Tokyo" })).toEqual({
        from: at("2026-12-23T00:00:00+09:00"),
        to: at("2026-12-24T00:00:00+09:00"),
      });
      expect(yield* resolvePeriod({ on: "today" }, { now, timeZone: "UTC" })).toEqual({
        from: at("2026-12-24T00:00:00Z"),
        to: at("2026-12-25T00:00:00Z"),
      });
    }),
  );

  it.effect("gives the days of a clock change their real length", () =>
    Effect.gen(function* () {
      const timeZone = "America/New_York";
      // Clocks go forward on 8 March 2026 and back on 1 November 2026.
      const spring = yield* resolvePeriod(
        { on: "yesterday" },
        { now: at("2026-03-09T00:30:00-04:00"), timeZone },
      );
      expect(spring).toEqual({
        from: at("2026-03-08T00:00:00-05:00"),
        to: at("2026-03-09T00:00:00-04:00"),
      });
      expect((spring?.to ?? 0) - (spring?.from ?? 0)).toBe(23 * HOUR);
      const autumn = yield* resolvePeriod(
        { on: "yesterday" },
        { now: at("2026-11-02T23:30:00-05:00"), timeZone },
      );
      expect((autumn?.to ?? 0) - (autumn?.from ?? 0)).toBe(25 * HOUR);
      // 24 hours before 00:30 on the day after the change would be the wrong date.
      expect(
        yield* resolvePeriod(
          { on: "yesterday" },
          { now: at("2026-11-02T00:30:00-05:00"), timeZone },
        ),
      ).toEqual(autumn);
    }),
  );

  it.effect("starts a day after midnight where a clock change skips midnight", () =>
    Effect.gen(function* () {
      const period = yield* resolvePeriod(
        { on: "2026-03-29" },
        { now: at("2026-04-01T00:00:00Z"), timeZone: "Asia/Beirut" },
      );
      expect(period).toEqual({
        from: at("2026-03-29T01:00:00+03:00"),
        to: at("2026-03-30T00:00:00+03:00"),
      });
    }),
  );

  it.effect("includes both days of a range, and takes exact times and open ends", () =>
    Effect.gen(function* () {
      const clock = { now: at("2026-12-23T12:00:00Z"), timeZone: "Europe/Berlin" };
      expect(yield* resolvePeriod({ from: "2026-12-01", to: "yesterday" }, clock)).toEqual({
        from: at("2026-12-01T00:00:00+01:00"),
        to: at("2026-12-23T00:00:00+01:00"),
      });
      expect(
        yield* resolvePeriod({ from: "2026-12-22T09:30", to: "2026-12-22T11:00" }, clock),
      ).toEqual({ from: at("2026-12-22T09:30:00+01:00"), to: at("2026-12-22T11:00:00+01:00") });
      expect(yield* resolvePeriod({ from: "2026-12-22" }, clock)).toEqual({
        from: at("2026-12-22T00:00:00+01:00"),
        to: Number.MAX_SAFE_INTEGER,
      });
      expect(yield* resolvePeriod({}, clock)).toBeUndefined();
    }),
  );

  it.effect("rejects dates that do not exist, contradictions and reversed periods", () =>
    Effect.gen(function* () {
      const clock = { now: at("2026-12-23T12:00:00Z"), timeZone: "UTC" };
      const failure = (input: Parameters<typeof resolvePeriod>[0], used = clock) =>
        resolvePeriod(input, used).pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );
      expect(yield* failure({ on: "2026-02-30" })).toContain("not a real date");
      expect(yield* failure({ on: "today", from: "2026-12-01" })).toContain("either on");
      expect(yield* failure({ from: "today", to: "yesterday" })).toContain("ends before it starts");
      expect(yield* failure({ on: "today" }, { ...clock, timeZone: "Nowhere" })).toContain(
        "Unknown time zone",
      );
    }),
  );
});
