import { afterAll, vi } from "vitest";

// React's test-only `act` export is absent from the production build.
process.env.NODE_ENV = "test";

// Never start the `claude`, `agy` or `codex` installed on this computer. A test that needs one names the fake.
process.env.CAKE_CLAUDE_EXECUTABLE = "/nowhere/claude";
process.env.CAKE_ANTIGRAVITY_EXECUTABLE = "/nowhere/agy";
process.env.CAKE_CODEX_EXECUTABLE = "/nowhere/codex";

// Most files share a worker (scripts/vitest-unit-projects.ts), so whatever a file
// changes in the process or the page is undone before the next one starts.
//
// Vitest restores spies after the hooks below. That puts back a fake timer that a file
// spied on, so every file also starts by taking the worker's own timers.
const timers = [
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "setImmediate",
  "clearImmediate",
  "queueMicrotask",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "Date",
  "performance",
].filter((name) => name in globalThis);
const worker = globalThis as { cakeTestTimers?: Record<string, unknown> };
worker.cakeTestTimers ??= Object.fromEntries(
  timers.map((name) => [name, Reflect.get(globalThis, name)]),
);
for (const name of timers) Reflect.set(globalThis, name, worker.cakeTestTimers[name]);
const environment = { ...process.env };
afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
  Object.assign(process.env, environment);
  // A window keeps its problems until a client can send them. The next file's client would.
  const { problemReports } = await import("../src/renderer/diagnostics/problem-reports");
  problemReports.connect(async () => true);
  await new Promise<void>((resolve) => setImmediate(resolve));
});
if (typeof document !== "undefined") {
  const { installFastComputedStyle } = await import("./helpers/fast-computed-style");
  installFastComputedStyle();
  // React records a stack for each of the first 10,000 elements of every second, only to name their
  // creator in its warnings. That took nine tenths of the time to create an element.
  const { default: React } = await import("react");
  const internals: unknown = Reflect.get(
    React,
    "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE",
  );
  if (typeof internals === "object" && internals && "recentlyCreatedOwnerStacks" in internals)
    Object.defineProperty(internals, "recentlyCreatedOwnerStacks", {
      configurable: true,
      get: () => Infinity,
      set: () => {},
    });
  const { cleanup } = await import("@testing-library/react");
  afterAll(() => {
    cleanup();
    window.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
    localStorage.clear();
    sessionStorage.clear();
  });
}

// jsdom has no modal top layer. Electron tests verify real stacking and focus.
if (typeof HTMLDialogElement !== "undefined" && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}

// jsdom does not perform layout. Geometry and scrolling are exercised in
// Electron; DOM-only component tests just need the browser observer API.
if (typeof window !== "undefined" && !("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class implements ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// jsdom has no SVG layout. Avatar animation reads geometry during setup even
// with reduced motion; real geometry and motion are verified in Electron.
if (typeof SVGElement !== "undefined" && !("getBBox" in SVGElement.prototype)) {
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 0, height: 0 }),
  });
}
if (typeof SVGElement !== "undefined" && !("getScreenCTM" in SVGElement.prototype)) {
  Object.defineProperty(SVGElement.prototype, "getScreenCTM", {
    configurable: true,
    value: () => null,
  });
}

// DOM-only tests default to reduced motion; real animation and media changes
// are verified in Electron (focused primitive tests can override this boundary).
if (typeof window !== "undefined" && !("FontFace" in globalThis)) {
  globalThis.FontFace = class {
    family: string;
    status: FontFaceLoadStatus = "unloaded";
    loaded: Promise<FontFace> = Promise.resolve(this as unknown as FontFace);
    constructor(family: string) {
      this.family = family;
    }
    load() {
      this.status = "loaded";
      return Promise.resolve(this as unknown as FontFace);
    }
  } as unknown as typeof FontFace;
  Object.defineProperty(document, "fonts", {
    value: { add() {}, check: () => true, load: async () => [] },
    configurable: true,
  });
}

if (typeof window !== "undefined" && typeof HTMLCanvasElement !== "undefined") {
  HTMLCanvasElement.prototype.getContext = (() =>
    new Proxy(
      { filter: "none", measureText: () => ({ width: 0 }) },
      { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) },
    )) as typeof HTMLCanvasElement.prototype.getContext;
}

if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  Object.assign(window, {
    matchMedia: (media: string): MediaQueryList => ({
      media,
      matches: media === "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => true,
    }),
  });
}

// Virtualized lists need a viewport to render rows; see the helper.
if (typeof window !== "undefined" && typeof HTMLElement !== "undefined") {
  const { installVirtualListLayout } = await import("./helpers/virtual-list-layout");
  installVirtualListLayout();
}
