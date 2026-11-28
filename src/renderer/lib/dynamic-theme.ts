import type { ColorScheme } from "../../contracts/themes/color-theme";
import {
  defaultDarkStart,
  defaultDarkEnd,
  localThemeTimePattern,
} from "../../contracts/themes/local-theme-time";

function minutes(time: string, fallback: string) {
  const valid = localThemeTimePattern.test(time) ? time : fallback;
  const [hour, minute] = valid.split(":");
  return Number(hour) * 60 + Number(minute);
}

export function scheduledColorScheme(now: Date, darkStart: string, darkEnd: string): ColorScheme {
  const current = now.getHours() * 60 + now.getMinutes();
  const start = minutes(darkStart, defaultDarkStart);
  const end = minutes(darkEnd, defaultDarkEnd);
  const dark = start <= end ? current >= start && current < end : current >= start || current < end;
  return dark ? "dark" : "light";
}

/** Follow local wall time, including skipped/repeated minutes and clock or zone changes. */
export function watchDynamicTheme(update: (now: Date) => void) {
  let timer: number | undefined;
  const refresh = () => {
    window.clearTimeout(timer);
    const now = new Date();
    update(now);
    timer = window.setTimeout(refresh, 60_000 - (now.getTime() % 60_000));
  };
  refresh();
  window.addEventListener("focus", refresh);
  window.addEventListener("pageshow", refresh);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("focus", refresh);
    window.removeEventListener("pageshow", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}
