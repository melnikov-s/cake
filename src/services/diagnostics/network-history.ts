import { Schema } from "effect";
import type { NetworkAmount, NetworkPeriod } from "../../contracts/application/network-use";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RECENT_BUCKET = 10 * MINUTE;
const kinds = ["opened", "accepted", "background"] as const;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
/** `[received, sent, connections]`. */
const SavedAmount = Schema.Tuple([Count, Count, Count]);
export const SavedNetworkBuckets = Schema.Array(
  Schema.Struct({
    start: Count,
    opened: SavedAmount,
    accepted: SavedAmount,
    background: SavedAmount,
  }),
);
type Saved = typeof SavedNetworkBuckets.Type;

const none: NetworkAmount = { receivedBytes: 0, sentBytes: 0, connections: 0 };
export const noTraffic: NetworkPeriod = { opened: none, accepted: none, background: none };

const addAmount = (left: NetworkAmount, right: NetworkAmount): NetworkAmount => ({
  receivedBytes: left.receivedBytes + right.receivedBytes,
  sentBytes: left.sentBytes + right.sentBytes,
  connections: left.connections + right.connections,
});
export const addTraffic = (left: NetworkPeriod, right: NetworkPeriod): NetworkPeriod => ({
  opened: addAmount(left.opened, right.opened),
  accepted: addAmount(left.accepted, right.accepted),
  background: addAmount(left.background, right.background),
});

/**
 * The last hour in ten-minute buckets and the day in hourly ones, so a day stays about 3 KB. A
 * bucket counts until all of it is too old: the hour can include 10 minutes more, the day an hour.
 */
export function makeNetworkHistory(now: () => number = Date.now) {
  let buckets = new Map<number, NetworkPeriod>();
  const merge = (target: typeof buckets, start: number, traffic: NetworkPeriod) =>
    target.set(start, addTraffic(target.get(start) ?? noTraffic, traffic));

  const compact = () => {
    const time = now();
    const kept: typeof buckets = new Map();
    for (const [start, traffic] of buckets) {
      if (start + HOUR <= time - DAY) continue;
      const recent = start + RECENT_BUCKET > time - HOUR;
      merge(kept, recent ? start : Math.floor(start / HOUR) * HOUR, traffic);
    }
    buckets = kept;
  };

  return {
    add: (traffic: NetworkPeriod) => {
      if (kinds.some((kind) => Object.values(traffic[kind]).some((amount) => amount > 0)))
        merge(buckets, Math.floor(now() / RECENT_BUCKET) * RECENT_BUCKET, traffic);
    },
    periods: () => {
      compact();
      const hourAgo = now() - HOUR;
      const kept = [...buckets];
      const recent = kept.filter(([start]) => start + RECENT_BUCKET > hourAgo);
      const sum = (entries: typeof kept) =>
        entries.reduce((total, [, traffic]) => addTraffic(total, traffic), noTraffic);
      return {
        countedSince: kept.length ? Math.min(...buckets.keys()) : null,
        lastHour: sum(recent),
        // `compact` keeps exactly the day.
        lastDay: sum(kept),
      };
    },
    save: (): Saved => {
      compact();
      const amount = ({ receivedBytes, sentBytes, connections }: NetworkAmount) =>
        [receivedBytes, sentBytes, connections] as const;
      return [...buckets].map(([start, { opened, accepted, background }]) => ({
        start,
        opened: amount(opened),
        accepted: amount(accepted),
        background: amount(background),
      }));
    },
    restore: (saved: Saved) => {
      const amount = ([receivedBytes, sentBytes, connections]: typeof SavedAmount.Type) => ({
        receivedBytes,
        sentBytes,
        connections,
      });
      for (const { start, opened, accepted, background } of saved)
        merge(buckets, start, {
          opened: amount(opened),
          accepted: amount(accepted),
          background: amount(background),
        });
      compact();
    },
  };
}
