import { Schema } from "effect";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Byte counts only. Which addresses they went to is never kept. */
export const NetworkAmount = Schema.Struct({
  receivedBytes: Count,
  sentBytes: Count,
  connections: Count,
});
export interface NetworkAmount extends Schema.Schema.Type<typeof NetworkAmount> {}

export const NetworkPeriod = Schema.Struct({
  /** Connections that Cake opened: models, web tools, updates, downloads. */
  opened: NetworkAmount,
  /** Connections from phones, browsers and other desktops to Cake. */
  accepted: NetworkAmount,
  /** The part of `opened` in minutes in which no agent worked and nobody used Cake. */
  background: NetworkAmount,
});
export interface NetworkPeriod extends Schema.Schema.Type<typeof NetworkPeriod> {}

export const NetworkReading = Schema.Struct({
  /** Null until something was counted. A later start than a day ago means a shorter history. */
  countedSince: Schema.NullOr(Schema.String),
  lastHour: NetworkPeriod,
  lastDay: NetworkPeriod,
  limits: Schema.Struct({ backgroundBytesPerDay: Count, totalBytesPerDay: Count }),
  /** One plain sentence while the last day is over a limit. */
  warning: Schema.NullOr(Schema.String),
});
export interface NetworkReading extends Schema.Schema.Type<typeof NetworkReading> {}

export const networkBytes = ({ receivedBytes, sentBytes }: NetworkAmount) =>
  receivedBytes + sentBytes;

const GB = 1_000_000_000;

/**
 * See docs/development/resource-use.md. All of Cake's speech models together are 2.2 GB, and an
 * agent sends its whole conversation with every request.
 */
export const networkLimits = {
  backgroundBytesPerDay: 5 * GB,
  totalBytesPerDay: 100 * GB,
} as const;
