import { WebContentsView, type BrowserWindow } from "electron";
import { Option, Schema } from "effect";
import {
  BROWSER_CDP_TIMEOUT_MS,
  BROWSER_NAVIGATION_TIMEOUT_MS,
} from "../../contracts/browser/browser-deadlines";
import { browserNativeOperation } from "./BrowserNativeOperation";
import {
  jsonValueSchema,
  type JsonObject,
  type JsonValue,
} from "../../contracts/serialization/json-contract";
import type { BrowserAction, BrowserBounds, BrowserState } from "./Browser";

import {
  browserStartupUrl,
  DEFAULT_BROWSER_URL,
} from "../../contracts/browser/browser-default-url";
const inspectedElementSchema = Schema.Struct({
  tagName: Schema.String,
  selector: Schema.String,
  outerHTML: Schema.String,
  text: Schema.String,
});

const BLANK_PAGE = "about:blank";
const WARM_INACTIVE_BLANKS_PER_WINDOW = 2;

interface BrowserEntry {
  readonly sessionId: string;
  ownerId: number;
  window: BrowserWindow;
  readonly view: WebContentsView;
  readonly cdpEvents: Array<{ readonly method: string; readonly params: JsonValue }>;
  ready: boolean;
  recreatableBlank: boolean;
  pendingCdp: number;
  inspecting: boolean;
  inspectionRevision: number;
}

type BrowserRuntimeEvent =
  | ({ readonly type: "browser-state-changed" } & BrowserState)
  | {
      readonly type: "browser-element-selected";
      readonly sessionId: string;
      readonly url: string;
      readonly tagName: string;
      readonly selector: string;
      readonly outerHTML: string;
      readonly text: string;
    };

export interface BrowserRuntimeOptions {
  readonly emit: (ownerId: number, event: BrowserRuntimeEvent) => void;
  /** Remote desktops never move an agent's Chromium view to another window implicitly. */
  readonly allowOwnerTransfer?: boolean;
}

/** Imperative Electron adapter kept behind the scoped Browser Service. */
export class BrowserRuntime {
  // Activation moves an entry to the end (most recently selected).
  private readonly entries = new Map<string, BrowserEntry>();
  private readonly retiredBlanks = new Map<string, number>();
  private readonly activeByOwner = new Map<number, string>();
  private readonly boundsByOwner = new Map<number, BrowserBounds>();
  private readonly fullscreenOwners = new Set<number>();

  constructor(private readonly options: BrowserRuntimeOptions) {}

  async open(
    ownerId: number,
    window: BrowserWindow,
    sessionId: string,
    url?: string,
    signal?: AbortSignal,
    startupUrl?: string,
    source: "user" | "automation" = "user",
  ): Promise<BrowserState> {
    signal?.throwIfAborted();
    let entry = this.entries.get(sessionId);
    if (entry?.view.webContents.isDestroyed()) {
      this.release(entry);
      entry = undefined;
    }
    if (entry && !entry.ready) throw new Error("Browser mode is opening");
    if (!entry) {
      const retiredOwner = this.retiredBlanks.get(sessionId);
      if (
        retiredOwner !== undefined &&
        retiredOwner !== ownerId &&
        this.options.allowOwnerTransfer === false
      )
        throw new Error("Browser view belongs to another window");
      const target = normalizeUrl(
        url ?? (retiredOwner === undefined ? browserStartupUrl(startupUrl) : BLANK_PAGE),
      );
      const view = new WebContentsView({
        webPreferences: {
          partition: "persist:cake-browser",
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      entry = {
        sessionId,
        ownerId,
        window,
        view,
        cdpEvents: [],
        ready: false,
        recreatableBlank: target === BLANK_PAGE && source === "user",
        pendingCdp: 0,
        inspecting: false,
        inspectionRevision: 0,
      };
      this.entries.set(sessionId, entry);
      let previous: string | undefined;
      let state: BrowserState;
      try {
        this.installListeners(entry);
        const created = entry;
        view.webContents.setWindowOpenHandler(({ url: target }) => {
          if (created.ready && /^https?:/i.test(target))
            void this.load(created, target).catch(() => undefined);
          return { action: "deny" };
        });
        // Native content paints above the renderer's clip. Match the workspace
        // pane's 10px radius inside its 1px hairline.
        view.setBorderRadius(9);
        view.setVisible(false);
        await this.load(entry, target, signal);
        signal?.throwIfAborted();
        if (
          this.entries.get(sessionId) !== entry ||
          window.isDestroyed() ||
          view.webContents.isDestroyed()
        )
          throw new Error("Browser window or view is unavailable");
        previous = this.activeByOwner.get(ownerId);
        state = this.activate(entry);
        entry.ready = true;
        this.options.emit(ownerId, { type: "browser-state-changed", ...state });
      } catch (error) {
        this.release(entry);
        const prior = previous && this.entries.get(previous);
        if (prior && !prior.view.webContents.isDestroyed()) {
          this.activeByOwner.set(ownerId, prior.sessionId);
          this.applyBounds(prior);
        }
        throw error;
      }
      this.retiredBlanks.delete(sessionId);
      this.trimWarmBlanks(ownerId);
      return state;
    } else if (entry.ownerId !== ownerId) {
      if (this.options.allowOwnerTransfer === false)
        throw new Error("Browser view belongs to another window");
      detach(entry.window, entry.view);
      if (this.activeByOwner.get(entry.ownerId) === sessionId)
        this.activeByOwner.delete(entry.ownerId);
      entry.ownerId = ownerId;
      entry.window = window;
    } else if (
      (url && normalizeUrl(url) !== entry.view.webContents.getURL()) ||
      (!entry.view.webContents.getURL() && !entry.view.webContents.isLoading())
    ) {
      // A default is not a navigation request. In particular, about:blank is an
      // existing location and must survive mode changes just like any other page.
      await this.load(entry, url ?? browserStartupUrl(startupUrl), signal);
      signal?.throwIfAborted();
    }

    if (source === "automation") entry.recreatableBlank = false;
    const state = this.activate(entry);
    this.options.emit(ownerId, { type: "browser-state-changed", ...state });
    this.trimWarmBlanks(ownerId);
    return state;
  }

  state(sessionId: string): BrowserState {
    return this.snapshot(this.require(sessionId));
  }

  stateForOwner(ownerId: number, sessionId: string): BrowserState {
    return this.snapshot(this.requireOwner(ownerId, sessionId));
  }

  updateBounds(ownerId: number, bounds: BrowserBounds): BrowserState {
    const entry = this.requireOwner(ownerId, bounds.sessionId);
    // Geometry is not a selection. A late hide for the previous surface must not
    // reselect it or overwrite the new surface's visibility and bounds.
    if (this.activeByOwner.get(ownerId) !== bounds.sessionId) return this.snapshot(entry);
    const previous = this.boundsByOwner.get(ownerId);
    this.boundsByOwner.set(
      ownerId,
      hasGeometry(bounds) || !previous ? bounds : { ...previous, visible: bounds.visible },
    );
    this.applyBounds(entry);
    return this.snapshot(entry);
  }

  setFullscreenSurfaceOpen(ownerId: number, open: boolean) {
    if (open) this.fullscreenOwners.add(ownerId);
    else this.fullscreenOwners.delete(ownerId);
    for (const entry of this.entries.values()) {
      if (entry.ownerId === ownerId) this.applyBounds(entry);
    }
  }

  async navigate(
    ownerId: number,
    sessionId: string,
    url: string,
    signal?: AbortSignal,
  ): Promise<BrowserState> {
    const entry = this.requireOwner(ownerId, sessionId);
    await this.load(entry, url, signal);
    signal?.throwIfAborted();
    return this.snapshot(entry);
  }

  action(ownerId: number, sessionId: string, action: BrowserAction): BrowserState {
    const entry = this.requireOwner(ownerId, sessionId);
    const contents = entry.view.webContents;
    if (action !== "stop") entry.recreatableBlank = false;
    if (action === "back" && contents.canGoBack()) contents.goBack();
    else if (action === "forward" && contents.canGoForward()) contents.goForward();
    else if (action === "reload") contents.reload();
    else if (action === "stop") contents.stop();
    return this.snapshot(entry);
  }

  async inspect(ownerId: number, sessionId: string): Promise<BrowserState> {
    const entry = this.requireOwner(ownerId, sessionId);
    entry.recreatableBlank = false;
    const revision = ++entry.inspectionRevision;
    entry.inspecting = true;
    this.emitState(entry);
    void this.completeInspection(entry, revision);
    return this.snapshot(entry);
  }

  owner(sessionId: string): number {
    return this.require(sessionId).ownerId;
  }

  async sendCdp(
    sessionId: string,
    method: string,
    params: JsonObject,
    signal?: AbortSignal,
    timeoutMs = BROWSER_CDP_TIMEOUT_MS,
  ): Promise<JsonValue> {
    const entry = this.require(sessionId);
    signal?.throwIfAborted();
    const contents = entry.view.webContents;
    entry.recreatableBlank = false;
    entry.pendingCdp++;
    try {
      const value = await browserNativeOperation({
        contents,
        operation: `CDP ${method}`,
        timeoutMs,
        signal,
        cdp: true,
        start: () => {
          this.attachDebugger(entry);
          return contents.debugger.sendCommand(method, params);
        },
        // Electron has no per-command cancel. Detaching releases the transport's pending
        // commands (including concurrent commands) and resets enabled CDP domains.
        // Already-executed page effects cannot be rolled back.
        cancel: () => {
          if (contents.debugger.isAttached()) contents.debugger.detach();
        },
      });
      return Schema.decodeUnknownSync(jsonValueSchema)(value ?? null);
    } finally {
      entry.pendingCdp--;
    }
  }

  private load(entry: BrowserEntry, url: string, signal?: AbortSignal) {
    const contents = entry.view.webContents;
    return browserNativeOperation({
      contents,
      operation: "Browser navigation",
      timeoutMs: BROWSER_NAVIGATION_TIMEOUT_MS,
      signal,
      start: () => {
        if (entry.ready) entry.recreatableBlank = false;
        return contents.loadURL(normalizeUrl(url));
      },
      cancel: () => contents.stop(),
    });
  }

  takeCdpEvents(sessionId: string, methods: ReadonlyArray<string>, limit: number, clear: boolean) {
    const entry = this.require(sessionId);
    const accepted = methods.length ? new Set(methods) : undefined;
    const selected = entry.cdpEvents
      .filter((event) => !accepted || accepted.has(event.method))
      .slice(-limit);
    if (clear) {
      if (!accepted) entry.cdpEvents.splice(0);
      else
        for (let index = entry.cdpEvents.length - 1; index >= 0; index -= 1)
          if (accepted.has(entry.cdpEvents[index]!.method)) entry.cdpEvents.splice(index, 1);
    }
    return selected;
  }

  /** Explicit user close, after confirmation that page state will be lost. */
  closeSession(ownerId: number, sessionId: string) {
    const entry = this.entries.get(sessionId);
    const owner = entry?.ownerId ?? this.retiredBlanks.get(sessionId);
    if (owner !== undefined && owner !== ownerId)
      throw new Error("Browser view belongs to another window");
    if (entry) {
      if (!entry.ready || entry.pendingCdp > 0 || entry.inspecting)
        throw new Error(
          "Wait for opening, automation, or element selection to finish before closing this page",
        );
      this.release(entry);
    }
    this.retiredBlanks.delete(sessionId);
  }

  closeForWindow(ownerId: number) {
    this.activeByOwner.delete(ownerId);
    this.boundsByOwner.delete(ownerId);
    this.fullscreenOwners.delete(ownerId);
    for (const entry of this.entries.values()) {
      if (entry.ownerId === ownerId) this.release(entry);
    }
    for (const [sessionId, owner] of this.retiredBlanks) {
      if (owner === ownerId) this.retiredBlanks.delete(sessionId);
    }
  }

  dispose() {
    for (const ownerId of new Set([...this.entries.values()].map((entry) => entry.ownerId)))
      this.closeForWindow(ownerId);
    this.fullscreenOwners.clear();
    this.retiredBlanks.clear();
  }

  private trimWarmBlanks(ownerId: number) {
    let warm = 0;
    // Never infer safety from visibility or URL alone. Only a fresh, unused
    // about:blank document is known not to hold page, history or automation state.
    for (const entry of [...this.entries.values()].reverse()) {
      if (
        entry.ownerId !== ownerId ||
        !entry.ready ||
        !entry.recreatableBlank ||
        this.activeByOwner.get(ownerId) === entry.sessionId
      )
        continue;
      const contents = entry.view.webContents;
      if (
        contents.isDestroyed() ||
        contents.isLoading() ||
        contents.getURL() !== BLANK_PAGE ||
        contents.canGoBack() ||
        contents.canGoForward() ||
        contents.debugger.isAttached()
      )
        continue;
      if (++warm <= WARM_INACTIVE_BLANKS_PER_WINDOW) continue;
      this.release(entry);
      this.retiredBlanks.set(entry.sessionId, ownerId);
    }
  }

  private release(entry: BrowserEntry) {
    if (this.entries.get(entry.sessionId) !== entry) return;
    this.entries.delete(entry.sessionId);
    if (this.activeByOwner.get(entry.ownerId) === entry.sessionId)
      this.activeByOwner.delete(entry.ownerId);
    entry.ready = false;
    entry.inspectionRevision++;
    detach(entry.window, entry.view);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
  }

  private activate(entry: BrowserEntry) {
    const { window, ownerId, sessionId } = entry;
    const state = this.snapshot(entry);
    if (!window.contentView.children.includes(entry.view))
      window.contentView.addChildView(entry.view);
    const previous = this.activeByOwner.get(ownerId);
    this.activeByOwner.set(ownerId, sessionId);
    try {
      this.applyBounds(entry);
    } catch (error) {
      if (previous === undefined) this.activeByOwner.delete(ownerId);
      else this.activeByOwner.set(ownerId, previous);
      throw error;
    }
    if (previous && previous !== sessionId) this.entries.get(previous)?.view.setVisible(false);
    this.entries.delete(sessionId);
    this.entries.set(sessionId, entry);
    return state;
  }

  private installListeners(entry: BrowserEntry) {
    const contents = entry.view.webContents;
    const emit = () => this.emitState(entry);
    const pin = () => {
      entry.recreatableBlank = false;
    };
    contents.on("will-navigate", pin);
    contents.on("devtools-opened", pin);
    contents.on("did-start-loading", emit);
    contents.on("did-stop-loading", emit);
    contents.on("did-navigate", emit);
    contents.on("did-navigate-in-page", emit);
    contents.on("page-title-updated", emit);
    contents.on("render-process-gone", emit);
    contents.debugger.on("message", (_event, method, params) => {
      const value = Option.getOrElse(
        Schema.decodeUnknownOption(jsonValueSchema)(params),
        () => null,
      );
      entry.cdpEvents.push({ method, params: value });
      if (entry.cdpEvents.length > 500) entry.cdpEvents.splice(0, entry.cdpEvents.length - 500);
    });
  }

  private async completeInspection(entry: BrowserEntry, revision: number) {
    try {
      const result = await entry.view.webContents.executeJavaScript(inspectorScript);
      if (revision !== entry.inspectionRevision) return;
      const selected = Schema.decodeUnknownOption(inspectedElementSchema)(result);
      entry.inspecting = false;
      if (Option.isSome(selected)) {
        this.options.emit(entry.ownerId, {
          type: "browser-element-selected",
          sessionId: entry.sessionId,
          url: entry.view.webContents.getURL(),
          tagName: selected.value.tagName.slice(0, 128),
          selector: selected.value.selector.slice(0, 4_096),
          outerHTML: selected.value.outerHTML.slice(0, 48_000),
          text: selected.value.text.slice(0, 8_000),
        });
      }
      this.emitState(entry);
    } catch {
      if (revision !== entry.inspectionRevision) return;
      entry.inspecting = false;
      this.emitState(entry);
    }
  }

  private attachDebugger(entry: BrowserEntry) {
    if (!entry.view.webContents.debugger.isAttached()) entry.view.webContents.debugger.attach();
  }

  private require(sessionId: string) {
    const entry = this.entries.get(sessionId);
    if (!entry?.ready || entry.view.webContents.isDestroyed())
      throw new Error("Browser mode is not open");
    return entry;
  }

  private requireOwner(ownerId: number, sessionId: string) {
    const entry = this.require(sessionId);
    if (entry.ownerId !== ownerId) throw new Error("Browser view belongs to another window");
    return entry;
  }

  private snapshot(entry: BrowserEntry): BrowserState {
    const contents = entry.view.webContents;
    return {
      sessionId: entry.sessionId,
      url: contents.getURL() || DEFAULT_BROWSER_URL,
      title: contents.getTitle(),
      loading: contents.isLoading(),
      canGoBack: contents.canGoBack(),
      canGoForward: contents.canGoForward(),
      inspecting: entry.inspecting,
    };
  }

  private emitState(entry: BrowserEntry) {
    if (!entry.ready || entry.view.webContents.isDestroyed()) return;
    this.options.emit(entry.ownerId, { type: "browser-state-changed", ...this.snapshot(entry) });
  }

  private applyBounds(entry: BrowserEntry) {
    const bounds = this.boundsByOwner.get(entry.ownerId);
    const active = this.activeByOwner.get(entry.ownerId) === entry.sessionId;
    entry.view.setVisible(
      Boolean(
        active &&
        !this.fullscreenOwners.has(entry.ownerId) &&
        bounds?.sessionId === entry.sessionId &&
        bounds.visible &&
        hasGeometry(bounds),
      ),
    );
    if (!bounds || !hasGeometry(bounds)) return;
    entry.view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    });
  }
}

function hasGeometry(bounds: BrowserBounds) {
  return bounds.width > 0 && bounds.height > 0;
}

function normalizeUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return DEFAULT_BROWSER_URL;
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function detach(window: BrowserWindow, view: WebContentsView) {
  if (!window.isDestroyed() && window.contentView.children.includes(view))
    window.contentView.removeChildView(view);
}

const inspectorScript = `(() => {
  const cancelKey = "__cakeCancelElementInspection";
  const previousCancel = globalThis[cancelKey];
  if (typeof previousCancel === "function") previousCancel();
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.setAttribute("data-cake-element-inspector", "");
    Object.assign(overlay.style, {
      position: "fixed",
      zIndex: "2147483647",
      pointerEvents: "none",
      boxSizing: "border-box",
      background: "rgba(111, 168, 220, 0.25)",
      border: "2px solid rgba(111, 168, 220, 0.95)",
      borderRadius: "2px",
      display: "none",
    });
    document.documentElement.append(overlay);

    let target;
    let settled = false;
    const cleanup = () => {
      document.removeEventListener("mousemove", move, true);
      document.removeEventListener("click", select, true);
      document.removeEventListener("keydown", keydown, true);
      window.removeEventListener("scroll", update, true);
      overlay.remove();
      if (globalThis[cancelKey] === cancel) delete globalThis[cancelKey];
    };
    const finish = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const cancel = () => finish(null);
    const update = () => {
      if (!target || !target.isConnected) {
        overlay.style.display = "none";
        return;
      }
      const rect = target.getBoundingClientRect();
      Object.assign(overlay.style, {
        display: rect.width > 0 && rect.height > 0 ? "block" : "none",
        left: rect.left + "px",
        top: rect.top + "px",
        width: rect.width + "px",
        height: rect.height + "px",
      });
    };
    const eventTarget = (event) => {
      const candidate = event.composedPath().find(
        (value) => value instanceof Element && value !== overlay,
      );
      return candidate instanceof Element ? candidate : undefined;
    };
    const move = (event) => {
      target = eventTarget(event);
      update();
    };
    const select = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      target = eventTarget(event) ?? target;
      if (!target) return;
      const tagName = target.tagName.toLowerCase();
      const escapedId = target.id ? CSS.escape(target.id) : "";
      const classes = [...target.classList].map((value) => CSS.escape(value));
      const selector = escapedId
        ? "#" + escapedId
        : classes.length
          ? tagName + "." + classes.join(".")
          : tagName;
      finish({
        tagName,
        selector,
        outerHTML: target.outerHTML || "",
        text: (target.textContent || "").replace(/\\s+/g, " ").trim(),
      });
    };
    const keydown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    };

    globalThis[cancelKey] = cancel;
    document.addEventListener("mousemove", move, true);
    document.addEventListener("click", select, true);
    document.addEventListener("keydown", keydown, true);
    window.addEventListener("scroll", update, true);
  });
})()`;
