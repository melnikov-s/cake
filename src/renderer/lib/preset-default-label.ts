import type { PresetDefaultStatus } from "../stores/ModelPresetSettingsStore";

export const clockTime = (date: Date) =>
  date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace("\u202f", " ");

/** "Thu 9:00 AM", because just after midnight "tomorrow" alone could mean either day. */
export const weekdayClockTime = (date: Date) =>
  `${date.toLocaleDateString([], { weekday: "short" })} ${clockTime(date)}`;

const dayAfter = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

/** "3:40 PM" today, "tomorrow", then "Jan 1". */
function formatDefaultUntil(until: string, now = new Date()) {
  const date = new Date(until);
  if (date.toDateString() === now.toDateString()) return clockTime(date);
  if (date.toDateString() === dayAfter(now).toDateString()) return "tomorrow";
  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() - now.getFullYear() > 1 ? { year: "numeric" } : null),
  });
}

export function presetDefaultLabel(status: PresetDefaultStatus | undefined) {
  const until = status && "until" in status && status.until && formatDefaultUntil(status.until);
  switch (status?.kind) {
    case undefined:
      return "Use as default";
    case "current":
      return until ? `Default until ${until}` : status?.goTo ? "Default" : "Default for now";
    case "next":
      return until ? `Then until ${until}` : "Next default";
    case "covered":
      return `Until ${until}`;
    case "go-to":
      return "Go-to";
  }
}

/** 9 AM on the next calendar day. */
export function tomorrowMorning(now = new Date()) {
  const date = dayAfter(now);
  date.setHours(9);
  return date;
}
