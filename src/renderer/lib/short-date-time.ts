/** The time alone for today, and the year only when it is another one. */
export function shortDateTime(value: string | number, now = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return String(value);
  const time: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString(undefined, time);
  return date.toLocaleString(undefined, {
    ...time,
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? null : { year: "numeric" }),
  });
}
