import { vi } from "vitest";

/** Testing Library only drains the user-event wrapper's zero-delay timer if it can
 * also see a Jest-compatible timer driver. Vitest supplies that same method. */
export function virtualTimers() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("jest", { advanceTimersByTime: vi.advanceTimersByTime });
}
export function restoreTimers() {
  vi.unstubAllGlobals();
  vi.useRealTimers();
}
