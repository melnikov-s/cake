const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** Always in cents, so that costs line up in a column. */
export const formatCost = (value: number) =>
  value > 0 && value < 0.005 ? "<$0.01" : dollars.format(value);
/** One digit after the point from a thousand on, also when it is 0. */
export const formatTokens = (count: number) =>
  count < 1_000 ? count.toLocaleString("en-US") : compact.format(count);
export const formatShare = (share: number) =>
  share > 0 && share < 0.0005 ? "<0.1%" : `${(share * 100).toFixed(1)}%`;
export const counted = (count: number, noun: string) =>
  `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
