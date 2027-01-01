/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { inlineWidgetErrorScript } from "../../../../src/services/widgets/inline-widget-errors";

const log = console.error;
afterEach(() => {
  console.error = log;
  vi.restoreAllMocks();
});

it("reports errors that a widget caught and requests that the sandbox refused, without plain messages", () => {
  const logged = vi.fn();
  console.error = logged;
  const listeners = new Map<string, EventListener>();
  vi.spyOn(window, "addEventListener").mockImplementation((type, listener) => {
    if (typeof listener === "function") listeners.set(type, listener as EventListener);
  });
  const post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
  const script = inlineWidgetErrorScript("token");
  new Function(script.slice("<script>".length, -"</script>".length))();

  console.error("Each child in a list should have a unique key");
  expect(post).not.toHaveBeenCalled();
  console.error("Could not draw", new TypeError("total is null"));
  // The browser's console still has both.
  expect(logged).toHaveBeenCalledTimes(2);
  listeners.get("securitypolicyviolation")!({
    blockedURI: "https://api.example/rates?key=secret#part",
    effectiveDirective: "connect-src",
  } as unknown as Event);

  expect(post.mock.calls.map(([message]) => message)).toEqual([
    {
      source: "cake-inline-widget",
      token: "token",
      type: "problem",
      value: { kind: "logged", text: expect.stringContaining("TypeError: total is null") },
    },
    {
      source: "cake-inline-widget",
      token: "token",
      type: "problem",
      value: { kind: "blocked", text: "connect-src does not allow https://api.example/rates" },
    },
  ]);
});
