// @vitest-environment jsdom
import { Schema } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ClientReport } from "../../../../src/contracts/diagnostics/client-report";
import {
  observeWindowErrors,
  ProblemReports,
} from "../../../../src/renderer/diagnostics/problem-reports";
import {
  currentAction,
  observeUserActions,
  resumeAction,
  startRequest,
} from "../../../../src/renderer/diagnostics/user-actions";

const stops: Array<() => void> = [];
beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<button aria-label="Buy milk" data-testid="new-session-button">Buy milk</button><input value="secret text">`;
  stops.push(observeUserActions(window));
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

function connected() {
  const reports = new ProblemReports();
  const sent: ClientReport[] = [];
  reports.connect(async (report) => {
    sent.push(Schema.decodeUnknownSync(ClientReport)(JSON.parse(JSON.stringify(report))));
    return true;
  });
  return { reports, sent };
}
const button = () => document.querySelector("button")!;

it("ties an uncaught error to the click and the requests that led to it", async () => {
  const { reports, sent } = connected();
  stops.push(observeWindowErrors(window, reports));
  let action: ReturnType<typeof startRequest> | undefined;
  button().addEventListener("click", () => (action = startRequest("projectSessions.open")));
  button().click();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(currentAction()).toBeUndefined();

  // The response arrives later. What the window does with it is still the same action.
  resumeAction(action!);
  expect(startRequest("sessionChats.history").trace).toBe(action!.trace);
  const error = new TypeError("Cannot read 'secret text'");
  window.dispatchEvent(new ErrorEvent("error", { error, message: error.message }));
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toMatchObject([
    {
      kind: "error",
      error: { type: "TypeError" },
      trace: action!.trace,
      action: "click new-session-button",
      started: ["projectSessions.open", "sessionChats.history"],
    },
  ]);
  expect(JSON.stringify(sent)).not.toMatch(/secret|milk/i);
});

it("reads where an error happened from Safari's stacks, and never the message", async () => {
  const { reports, sent } = connected();
  reports.report(
    Object.assign(new TypeError("undefined is not an object (evaluating 'secret.text')"), {
      stack: [
        "draw@https://cake.example/assets/index-1a2b.js:7:31",
        "https://cake.example/assets/index-1a2b.js:9:2",
        "forEach@[native code]",
        "@https://elsewhere.example/secret/page.js:1:1",
      ].join("\n"),
    }),
    { kind: "error" },
  );
  // A message that looks like a stack is still only a message.
  reports.report(
    Object.assign(new RangeError("draw@https://x.example/assets/secret.js:1:1"), {
      stack:
        "RangeError: draw@https://x.example/assets/secret.js:1:1\n    at save (http://localhost/assets/app.js:7:3)",
    }),
    { kind: "error" },
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(sent.map(({ error }) => error)).toEqual([
    {
      type: "TypeError",
      hint: "property of undefined or null",
      at: ["draw assets/index-1a2b.js:7:31", "assets/index-1a2b.js:9:2"],
    },
    { type: "RangeError", at: ["save assets/app.js:7:3"] },
  ]);
  expect(JSON.stringify(sent)).not.toContain("secret");
});

it("ties a rejection to the click even though the browser announces it later", async () => {
  const { reports, sent } = connected();
  button().click();
  await vi.advanceTimersByTimeAsync(5);
  reports.report(new TypeError("no"), { kind: "rejection" });
  await vi.advanceTimersByTimeAsync(1_000);
  reports.report(new RangeError("by itself"), { kind: "rejection" });
  await vi.advanceTimersByTimeAsync(0);
  expect(sent.map(({ action }) => action)).toEqual(["click new-session-button", undefined]);
});

it("gives separate actions, and requests Cake makes by itself, traces of their own", () => {
  const traces: string[] = [];
  button().addEventListener("click", () => traces.push(startRequest("a.b").trace));
  button().click();
  button().click();
  vi.runAllTimers();
  traces.push(startRequest("a.b").trace, startRequest("a.b").trace);
  expect(new Set(traces).size).toBe(4);
  for (const trace of traces) expect(trace).toMatch(/^[0-9a-f]{32}$/);
});

it("never records which key was pressed or what a field contains", () => {
  document
    .querySelector("input")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true }));
  expect(currentAction()!.label).toBe("key input");
});

it("counts a repeating problem instead of sending it again", async () => {
  const { reports, sent } = connected();
  const fail = () =>
    reports.report(
      Object.assign(new RangeError("again"), {
        stack: "RangeError: again\n    at save (http://localhost/assets/app-1a2b.js:7:3)",
      }),
      { kind: "error" },
    );
  for (let index = 0; index < 500; index++) fail();
  await vi.advanceTimersByTimeAsync(61_000);
  expect(sent).toHaveLength(1);
  fail();
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({ repeats: 499 });
});

it("keeps the latest problems while there is no connection, then sends each once", async () => {
  const reports = new ProblemReports();
  const operation = (index: number) => `group.operation${"x".repeat(index)}`;
  for (let index = 0; index < 50; index++)
    reports.report(new Error("offline"), { kind: "request", request: operation(index) });
  let online = false;
  const sent: ClientReport[] = [];
  reports.connect(async (report) => {
    if (online) sent.push(report);
    return online;
  });
  await vi.advanceTimersByTimeAsync(10_000);
  online = true;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sent.map(({ request }) => request)).toEqual(
    Array.from({ length: 20 }, (_, index) => operation(index + 30)),
  );
  expect(sent[0]!.agoMs).toBeGreaterThanOrEqual(10_000);
});

it.each([
  undefined,
  null,
  "a sentence",
  7,
  Object.create(null),
  new Proxy(
    {},
    {
      get: () => {
        throw new Error("no");
      },
    },
  ),
])("accepts whatever was thrown: %#", async (thrown) => {
  const { reports, sent } = connected();
  expect(() => reports.report(thrown, { kind: "rejection" })).not.toThrow();
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sent)).not.toContain("a sentence");
});

it("reports how a stroke was interrupted, and nothing that could say where", async () => {
  const { reports, sent } = connected();
  const stroke = {
    kind: "stroke",
    event: "pointerup",
    reason: "pen-mouse",
    idChanged: true,
    captureLost: false,
    buttons: 0,
    durationMs: 240,
  } as const;
  reports.report({ name: "StrokeInterrupted" }, stroke);
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toMatchObject([{ ...stroke, error: { type: "StrokeInterrupted" } }]);
  const accepts = Schema.is(ClientReport);
  expect(accepts(sent[0])).toBe(true);
  expect(accepts({ ...sent[0], reason: "at 120, 80" })).toBe(false);
});
