/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CakeArtifactV1 } from "../../../src/contracts/artifacts/artifact-contract";
import type { ClientReport } from "../../../src/contracts/diagnostics/client-report";
import { makeWidgetDownloads } from "../../../src/renderer/client/widget-downloads";
import { WidgetArtifact } from "../../../src/renderer/components/widget-artifact";
import { problemReports } from "../../../src/renderer/diagnostics/problem-reports";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const digest = "a".repeat(64);
const artifact: Extract<CakeArtifactV1, { kind: "widget" }> = {
  protocol: "cake.artifact/v1",
  id: "drawing",
  sessionId: "session",
  revision: 1,
  kind: "widget",
  title: "Drawing",
  payload: {
    language: "html",
    source: "<h1>Drawing</h1>",
    browser: { digest },
    brief: "Fixture",
    generationSessionId: "generation",
  },
  fallback: { markdown: "Drawing fallback" },
  interaction: { mode: "present" },
};

/** Cake's server, as a browser sees it: each request answers in parts that the test sends. */
function server() {
  const requests: { url: string; send(part: string): void; end(): void }[] = [];
  vi.stubGlobal("fetch", async (url: string, { signal }: RequestInit) => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => void (body = controller),
    });
    signal?.addEventListener("abort", () => body.error(signal.reason));
    requests.push({
      url,
      send: (part) => body.enqueue(new TextEncoder().encode(part)),
      end: () => body.close(),
    });
    return new Response(stream, { headers: { "Cake-Content-Length": "100" } });
  });
  return requests;
}

function openDrawing() {
  let opened = 0;
  const token = () => `00000000-0000-4000-8000-${String(opened).padStart(12, "0")}`;
  const release = vi.fn(async () => {});
  const fixture = createRendererStoreFixture({
    client: {
      widgetDownloads: makeWidgetDownloads(),
      inlineWidgets: {
        open: async () => {
          opened += 1;
          return { token: token(), url: `cake-widget://document/${token()}` };
        },
        release,
      },
    },
  });
  const store = fixture.root.inlineWidgetStore;
  render(<WidgetArtifact surface="chat" artifact={artifact} inlineWidgets={store} />);
  const frame = () => screen.getByTitle<HTMLIFrameElement>("Drawing");
  const shown: string[] = [];
  return {
    store,
    release,
    frame,
    shown,
    /** What the page in the frame says to its host. */
    say: (type: string, value?: unknown, from = frame(), as = token()) =>
      act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: from.contentWindow,
            data: { source: "cake-inline-widget", token: as, type, value },
          }),
        );
      }),
    /** The page is there and asks for the saved document. */
    async askForDocument() {
      vi.spyOn(frame().contentWindow!, "postMessage").mockImplementation((message) => {
        if (message.type === "document") shown.push(message.value);
      });
      await this.say("document-request", undefined);
    },
    [Symbol.dispose]() {
      cleanup();
      fixture[Symbol.dispose]();
    },
  };
}

const seconds = (count: number) => act(() => vi.advanceTimersByTimeAsync(count * 1_000));
let logged: ClientReport[];
beforeEach(() => {
  vi.useFakeTimers();
  logged = [];
  problemReports.connect(async (report) => {
    logged.push(report);
    return true;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows a slow download that goes on, however long it takes, and then the widget", async () => {
  const requests = server();
  using drawing = openDrawing();
  await seconds(0);
  expect(new URL(drawing.frame().src).pathname).toMatch(/^\/widget-assets\/frame\//);
  await drawing.askForDocument();
  expect(requests.map(({ url }) => url)).toEqual([`/widget-assets/output/${digest}`]);
  for (let part = 1; part < 10; part += 1) {
    await seconds(10);
    requests[0]!.send("0123456789");
    await seconds(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(String(part * 10));
  }
  requests[0]!.send("0123456789");
  requests[0]!.end();
  await seconds(0);
  expect(drawing.shown).toEqual(["0123456789".repeat(10)]);
  expect(screen.getByRole("status", { name: "Loading Drawing" })).toBeDefined();
  await drawing.say("height", 300);
  await seconds(600);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(logged).toEqual([]);
});

it("ends a download that got stuck with a clear message, no repair, and a log entry", async () => {
  const requests = server();
  using drawing = openDrawing();
  Object.defineProperty(drawing.store, "canRepair", { configurable: true, get: () => true });
  await seconds(0);
  await drawing.askForDocument();
  requests[0]!.send("0123456789");
  await seconds(14);
  expect(screen.queryByRole("alert")).toBeNull();
  await seconds(2);
  expect(screen.getByRole("alert").textContent).toMatch(
    /Widget not loaded.*Nothing arrived for 15 seconds/,
  );
  expect(screen.queryByRole("button", { name: "Repair" })).toBeNull();
  expect(logged).toMatchObject([
    {
      kind: "widget",
      phase: "downloading",
      error: { type: "WidgetDownloadError", code: "Stalled" },
    },
  ]);

  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Retry" })));
  await drawing.askForDocument();
  requests[1]!.send("complete");
  requests[1]!.end();
  await seconds(0);
  expect(drawing.shown).toEqual(["complete"]);
  await drawing.say("ready", true);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offers a repair for a widget whose own code fails, and logs where", async () => {
  server();
  using drawing = openDrawing();
  Object.defineProperty(drawing.store, "canRepair", { configurable: true, get: () => true });
  await seconds(0);
  await drawing.say("height", 300);
  // A browser's announcement of a harmless layout loop is no failure.
  await drawing.say("error", "ResizeObserver loop completed with undelivered notifications.");
  expect(screen.queryByRole("alert")).toBeNull();
  await drawing.say(
    "error",
    "TypeError: undefined is not an object (evaluating 'a.b')\ndraw@https://cake.example/widget-assets/frame/x:7:3",
  );
  expect(screen.getByRole("alert").textContent).toContain("Widget stopped");
  expect(screen.getByRole("button", { name: "Repair" })).toBeDefined();
  expect(logged).toMatchObject([
    { kind: "widget", phase: "running", error: { type: "TypeError" } },
  ]);
});

it("keeps a running widget and its unsaved work when Cake reconnects", async () => {
  server();
  using drawing = openDrawing();
  await seconds(0);
  await drawing.say("height", 300);
  const frame = drawing.frame();
  const page = frame.contentWindow;
  const src = frame.src;
  await act(async () => drawing.store.backendReconnected());
  await seconds(60);
  expect(drawing.frame()).toBe(frame);
  expect(frame.contentWindow).toBe(page);
  expect(frame.src).toBe(src);
  // The frame still speaks with the token it was opened with.
  await drawing.say("error", "Error: later", frame, "00000000-0000-4000-8000-000000000001");
  expect(screen.getByRole("alert")).toBeDefined();
});
