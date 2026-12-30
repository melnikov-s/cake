/** @vitest-environment jsdom */
import { createStore } from "r-state-tree";
import { afterEach, expect, it, vi } from "vitest";
import type { Appearance } from "../../../src/contracts/application/appearance";
import { AppearanceSettingsStore } from "../../../src/renderer/stores/AppearanceSettingsStore";
import { mountWithClient } from "./mount-with-client";
import { createTestClient, testCakeAppearance } from "./test-client";

afterEach(() => vi.useRealTimers());

/** The Store alone, in a window of a Cake that has these values. */
function mountAppearance(values: Appearance["values"] = {}) {
  const cake = testCakeAppearance({ values, importedThemes: [] });
  const { root, subject } = mountWithClient(
    createStore(AppearanceSettingsStore, {}),
    createTestClient({ application: cake.application }),
  );
  subject.applyCakeAppearance(cake.current());
  return Object.assign(subject, { [Symbol.dispose]: () => root[Symbol.dispose]() });
}

it("leaves both controls off until they are chosen", () => {
  using appearance = mountAppearance({ theme: "dark" });
  expect(appearance.resolvedMode).toBe("dark");
  expect(appearance.shadeChatImages).toBe(false);
  expect(appearance.values).toMatchObject({
    dynamicThemeEnabled: false,
    blindersEnabled: false,
    darkStart: "19:00",
    darkEnd: "07:00",
  });
});

it("changes at both overnight boundaries, keeps palettes, and ignores OS changes until turned off", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 0, 15, 18, 59, 58));
  using appearance = mountAppearance();
  appearance.setPreferredTheme("light", "bundled:solarized-light");
  appearance.setPreferredTheme("dark", "bundled:nord");
  appearance.setBlindersEnabled(true);
  appearance.setDynamicThemeEnabled(true);
  expect(appearance.themeState.effective.choice).toBe("bundled:solarized-light");
  expect(appearance.shadeChatImages).toBe(false);
  vi.advanceTimersByTime(2_000);
  expect(appearance.themeState.effective.choice).toBe("bundled:nord");
  expect(appearance.shadeChatImages).toBe(true);
  vi.advanceTimersByTime(12 * 60 * 60_000);
  expect(appearance.themeState.effective.choice).toBe("bundled:solarized-light");

  appearance.setSystemColorScheme("dark");
  expect(appearance.resolvedMode).toBe("light");
  appearance.setDynamicThemeEnabled(false);
  expect(appearance.theme).toBe("system");
  expect(appearance.resolvedMode).toBe("dark");
  expect(appearance.shadeChatImages).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("tracks a daytime range, refreshes after a clock jump, and stops on disposal", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 0, 15, 8, 59, 59));
  const appearance = mountAppearance({
    theme: "light",
    dynamicThemeEnabled: true,
    darkStart: "09:00",
    darkEnd: "17:00",
  });
  try {
    expect(appearance.resolvedMode).toBe("light");
    vi.advanceTimersByTime(1_000);
    expect(appearance.resolvedMode).toBe("dark");
    vi.setSystemTime(new Date(2026, 0, 15, 17));
    window.dispatchEvent(new Event("focus"));
    expect(appearance.resolvedMode).toBe("light");
    vi.setSystemTime(new Date(2026, 0, 15, 10));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(appearance.resolvedMode).toBe("dark");

    appearance.setDarkTime("end", "09:00");
    expect(appearance.resolvedMode).toBe("light"); // Equal means no dark period.
    appearance.setDarkTime("end", "24:00");
    expect(appearance.darkEnd).toBe("09:00");
  } finally {
    appearance[Symbol.dispose]();
  }
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("pageshow"));
  document.dispatchEvent(new Event("visibilitychange"));
  expect(vi.getTimerCount()).toBe(0);
});
