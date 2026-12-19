import { Store } from "r-state-tree";
import { DEFAULT_BROWSER_URL } from "../../contracts/browser/browser-default-url";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import type { Attachment } from "../../contracts/conversations/session-contract";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import type { BrowserStateSnapshot } from "../client/Client";
import type { StoreEvent } from "../events/StoreEvent";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import { ProjectRailInsetContext } from "./context/ProjectRailInsetContext";
import { TerminalTopInsetContext } from "./context/TerminalTopInsetContext";

export interface BrowserStoreProps {
  sessionId(): string | undefined;
  projectPath(): string | undefined;
  browserHost?: boolean;
  onBrowserUnavailable?(): void;
  presentationMode(): ProjectSessionPresentationMode;
  setPresentationMode(mode: ProjectSessionPresentationMode): void;
  chatSidebarVisible(): boolean;
  chatSidebarWidth(): number;
  setChatSidebarWidth(width: number): void;
  appendAttachment(attachment: Attachment): void;
}

export interface BrowserViewport {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const EMPTY_VIEWPORT: BrowserViewport = { x: 0, y: 0, width: 0, height: 0 };

/** Owns Browser Mode presentation, navigation, inspection, and native-view geometry. */
export class BrowserStore extends Store<BrowserStoreProps> {
  visible = false;
  url = DEFAULT_BROWSER_URL;
  address = this.url;
  title = "";
  loading = false;
  canGoBack = false;
  canGoForward = false;
  inspecting = false;
  addressEditing = false;
  error: string | undefined;
  errorDetails: string | undefined;
  measuredBounds: BrowserViewport | undefined;
  private openedSessionId: string | undefined;
  private opening: { sessionId: string; controller: AbortController } | undefined;
  private stateSessionId: string | undefined;

  get browser() {
    return ClientContext.consume(this)!.browser;
  }

  get sessionId() {
    return this.props.sessionId();
  }

  /** Do not report the default address or a previous session's retained URL as current. */
  get currentLocation() {
    return this.openedSessionId === this.sessionId && this.stateSessionId === this.sessionId
      ? this.url
      : undefined;
  }

  get hasOpenPage() {
    return this.openedSessionId !== undefined && this.openedSessionId === this.sessionId;
  }

  get chatSidebarVisible() {
    return this.props.chatSidebarVisible();
  }

  get chatSidebarWidth() {
    return this.props.chatSidebarWidth();
  }

  get nativeViewBounds() {
    const rect = this.measuredBounds ?? EMPTY_VIEWPORT;
    // Native Chromium paints above renderer overlays, so leave the floating
    // terminal's region clear without navigating or recreating the browser.
    const coveredHeight = Math.min(
      rect.height,
      Math.max(0, TerminalTopInsetContext.consume(this) - rect.y),
    );
    const height = rect.height - coveredHeight;
    const coveredWidth = Math.min(
      rect.width,
      Math.max(0, ProjectRailInsetContext.consume(this) - rect.x),
    );
    const width = rect.width - coveredWidth;
    return {
      // Geometry belongs to the opened native view, even after selection has changed.
      sessionId: this.openedSessionId ?? "",
      visible: this.visible && this.openedSessionId === this.sessionId && width > 0 && height > 0,
      x: rect.x + coveredWidth,
      y: rect.y + coveredHeight,
      width,
      height,
    };
  }

  constructor(props: BrowserStore["props"]) {
    super(props);
    this.reaction(
      () => this.sessionId,
      (sessionId) => {
        if (this.opening && this.opening.sessionId !== sessionId) this.cancelOpen();
      },
    );
    this.reaction(
      () => JSON.stringify(this.nativeViewBounds),
      () => void this.pushBounds(),
    );
  }

  async show() {
    if (this.props.browserHost) {
      this.unavailable();
      return;
    }
    const sessionId = this.sessionId;
    if (!sessionId || this.opening?.sessionId === sessionId) return;
    this.cancelOpen();
    const controller = new AbortController();
    this.opening = { sessionId, controller };
    const signal = AbortSignal.any([this.signal, controller.signal]);
    this.props.setPresentationMode("browser");
    this.visible = true;
    this.error = undefined;
    this.errorDetails = undefined;
    try {
      const projectPath = this.props.projectPath();
      const startupUrl = projectPath
        ? ProjectCatalogContext.consume(this)!.browserDefaultUrl(projectPath)
        : DEFAULT_BROWSER_URL;
      const state = await this.browser.open(sessionId, undefined, {
        signal,
        startupUrl,
      });
      if (signal.aborted || this.sessionId !== sessionId) return;
      this.openedSessionId = sessionId;
      this.applyState(state);
    } catch (error) {
      if (!signal.aborted && this.sessionId === sessionId) this.setError(error);
    } finally {
      if (this.opening?.controller === controller) this.opening = undefined;
    }
  }

  async closePage(sessionId: string) {
    if (this.sessionId !== sessionId || !this.hasOpenPage) return;
    try {
      await this.browser.closePage(sessionId, { signal: this.signal });
      if (this.signal.aborted || this.sessionId !== sessionId) return;
      this.openedSessionId = undefined;
      this.stateSessionId = undefined;
      this.suspend();
      this.props.setPresentationMode("normal");
    } catch (error) {
      if (!this.signal.aborted && this.sessionId === sessionId) this.setError(error);
    }
  }

  async restore() {
    if (this.props.presentationMode() === "browser") await this.show();
  }

  showAgentBrowser() {
    if (this.props.browserHost) {
      this.unavailable();
      return;
    }
    const sessionId = this.sessionId;
    if (!sessionId) return;
    this.props.setPresentationMode("browser");
    this.visible = true;
    this.openedSessionId = sessionId;
    void this.refresh();
  }

  async refresh() {
    const sessionId = this.sessionId;
    if (!sessionId) return;
    try {
      this.applyState(await this.browser.state(sessionId, { signal: this.signal }));
    } catch (error) {
      if (!this.signal.aborted) this.setError(error);
    }
  }

  setAddress(value: string) {
    this.address = value;
  }

  beginAddressEditing() {
    this.addressEditing = true;
  }

  endAddressEditing() {
    this.addressEditing = false;
  }

  async navigate(address = this.address) {
    const sessionId = this.sessionId;
    if (!sessionId || !address.trim()) return;
    this.address = address;
    this.addressEditing = false;
    try {
      let target = address;
      if (address.startsWith("backend://")) {
        const preview = new URL(address);
        if (
          preview.hostname !== "localhost" ||
          preview.username ||
          preview.password ||
          !preview.port
        )
          throw new Error("Backend previews require backend://localhost:<port>/");
        const endpoint = await this.browser.preview(sessionId, Number(preview.port), {
          signal: this.signal,
        });
        target = new URL(preview.pathname.slice(1) + preview.search + preview.hash, endpoint).href;
      }
      this.applyState(await this.browser.navigate(sessionId, target, { signal: this.signal }));
    } catch (error) {
      if (!this.signal.aborted) this.setError(error);
    }
  }

  async action(action: "back" | "forward" | "reload" | "stop") {
    const sessionId = this.sessionId;
    if (!sessionId) return;
    try {
      this.applyState(await this.browser.action(sessionId, action, { signal: this.signal }));
    } catch (error) {
      if (!this.signal.aborted) this.setError(error);
    }
  }

  async inspect() {
    const sessionId = this.sessionId;
    if (!sessionId) return;
    try {
      this.applyState(await this.browser.inspect(sessionId, { signal: this.signal }));
    } catch (error) {
      if (!this.signal.aborted) this.setError(error);
    }
  }

  receive(event: StoreEvent) {
    const sessionId = this.sessionId;
    if (!sessionId || !("sessionId" in event) || event.sessionId !== sessionId) return;
    if (event.type === "browser-state-changed") {
      this.applyState(event);
      return;
    }
    if (event.type === "browser-element-selected") {
      this.inspecting = false;
      this.props.appendAttachment({
        kind: "browser",
        name: (event.selector || event.tagName).slice(0, 512),
        url: event.url,
        tagName: event.tagName,
        selector: event.selector,
        outerHTML: event.outerHTML,
        text: event.text,
      });
    }
  }

  setMeasuredBounds(bounds: BrowserViewport | undefined) {
    this.measuredBounds = bounds;
  }

  setChatSidebarWidth(width: number) {
    this.props.setChatSidebarWidth(width);
  }

  suspend() {
    this.cancelOpen();
    this.visible = false;
    // The native view isn't clipped by React. Release it before navigation does
    // destination work, even inside a batch that defers the bounds reaction.
    // Reopening reclaims the same Chromium page once main confirms activation.
    if (this.openedSessionId) {
      void this.pushBounds();
      this.openedSessionId = undefined;
    }
  }

  private cancelOpen() {
    this.opening?.controller.abort();
    this.opening = undefined;
  }

  private unavailable() {
    this.suspend();
    if (this.props.presentationMode() === "browser") this.props.setPresentationMode("normal");
    this.props.onBrowserUnavailable?.();
  }

  private applyState(state: BrowserStateSnapshot) {
    if (state.sessionId !== this.sessionId) return;
    this.stateSessionId = state.sessionId;
    this.url = state.url;
    if (!this.addressEditing) this.address = state.url;
    this.title = state.title;
    this.loading = state.loading;
    this.canGoBack = state.canGoBack;
    this.canGoForward = state.canGoForward;
    this.inspecting = state.inspecting;
  }

  private async pushBounds() {
    const bounds = this.nativeViewBounds;
    if (!bounds.sessionId) return;
    try {
      this.applyState(await this.browser.updateBounds(bounds, { signal: this.signal }));
    } catch {
      // A superseded geometry update is harmless; the next derived change pushes again.
    }
  }

  private setError(error: unknown) {
    const described = describeError(error, "Browser mode");
    this.error = described.message;
    this.errorDetails = described.details;
  }
}
