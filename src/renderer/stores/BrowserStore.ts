import { Store } from "r-state-tree";
import {
  backendPreviewProblem,
  browserAddressProblem,
  browserHomeUrl,
  canonicalBrowserAddress,
  DEFAULT_BROWSER_URL,
  isBackendPreviewAddress,
  parseBackendPreview,
} from "../../contracts/browser/browser-address";
import type { BrowserMenu } from "../../contracts/browser/browser-menu";
import {
  BROWSER_FAVORITE_NAME_MAX_LENGTH,
  type BrowserFavorite,
  type BrowserPreferencesScope,
} from "../../contracts/browser/browser-preferences";
import { BrowserPreferencesContext } from "./context/BrowserPreferencesContext";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import type { Attachment } from "../../contracts/conversations/session-contract";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import type { BrowserStateSnapshot } from "../client/Client";
import type { StoreEvent } from "../events/StoreEvent";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import { ProjectRailInsetContext } from "./context/ProjectRailInsetContext";
import { NativeViewTopInsetContext } from "./context/NativeViewTopInsetContext";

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

/** A favorite and the list it is in: a project's path, or null for all projects. */
export interface PlacedFavorite extends BrowserFavorite {
  readonly scope: BrowserPreferencesScope;
  readonly index: number;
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
  /** The favorite whose name is being edited in the bar. */
  renaming: Pick<PlacedFavorite, "scope" | "url"> | undefined;
  /** The backend service behind the open preview, whose own address is temporary. */
  private preview: { endpoint: string; port: number } | undefined;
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

  private get preferences() {
    return BrowserPreferencesContext.consume(this)!;
  }

  /** Undefined in global Cake Chat, where only the all-projects choices apply. */
  get project() {
    const projectPath = this.props.projectPath();
    return projectPath ? ProjectCatalogContext.consume(this)!.owning(projectPath) : undefined;
  }

  get homeUrl() {
    return browserHomeUrl(this.project?.settings.browserDefaultUrl, this.preferences.homeUrl);
  }

  /** All-projects favorites first, so they keep their place in every project. */
  get favorites(): ReadonlyArray<PlacedFavorite> {
    return [
      ...this.favoritesIn(null),
      ...(this.project ? this.favoritesIn(this.project.path) : []),
    ];
  }

  private favoritesIn(scope: BrowserPreferencesScope): ReadonlyArray<PlacedFavorite> {
    const favorites =
      scope === null ? this.preferences.favorites : this.project?.settings.browserFavorites;
    return (favorites ?? []).map((favorite, index) => ({ ...favorite, scope, index }));
  }

  /** The current page's lasting address, or undefined when it has none to save. */
  get pageAddress() {
    const url = this.currentLocation;
    if (!url) return undefined;
    const address =
      this.preview && url.startsWith(this.preview.endpoint)
        ? `backend://localhost:${this.preview.port}/${url.slice(this.preview.endpoint.length)}`
        : url;
    return browserAddressProblem(address) ? undefined : canonicalBrowserAddress(address);
  }

  get pageIsFavorite() {
    return this.favorites.some(({ url }) => url === this.pageAddress);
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
      Math.max(0, NativeViewTopInsetContext.consume(this) - rect.y),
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

  /** Opens the page, at `url` when it is given and otherwise at the home page. */
  async show(url?: string) {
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
      const state = await this.browser.open(sessionId, url, {
        signal,
        startupUrl: this.homeUrl,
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
    // A home page that failed to load leaves no page, so this address has to open one.
    if (!this.hasOpenPage && !this.opening && !isBackendPreviewAddress(address))
      return this.show(address);
    try {
      let target = address;
      if (isBackendPreviewAddress(address)) {
        const preview = parseBackendPreview(address);
        if (!preview) throw new Error(backendPreviewProblem);
        const endpoint = await this.browser.preview(sessionId, preview.port, {
          signal: this.signal,
        });
        this.preview = { endpoint, port: preview.port };
        target = new URL(preview.path, endpoint).href;
      }
      this.applyState(await this.browser.navigate(sessionId, target, { signal: this.signal }));
    } catch (error) {
      if (!this.signal.aborted) this.setError(error);
    }
  }

  goHome() {
    return this.navigate(this.homeUrl);
  }

  /** Where the current page is saved, and choices to change that. */
  async showPageMenu(x: number, y: number) {
    const address = this.pageAddress;
    if (!address) return;
    const isIn = (scope: BrowserPreferencesScope) =>
      this.favoritesIn(scope).some(({ url }) => url === address);
    const name =
      this.title.trim().slice(0, BROWSER_FAVORITE_NAME_MAX_LENGTH).trim() ||
      address.slice(0, BROWSER_FAVORITE_NAME_MAX_LENGTH);
    await this.chooseForPage(address, name, x, y, {
      _tag: "Page",
      favorite: {
        allProjects: isIn(null),
        project: this.project !== undefined && isIn(this.project.path),
      },
      home: this.homeMarks(address),
    });
  }

  async showHomeMenu(x: number, y: number) {
    const address = this.pageAddress;
    if (address)
      await this.chooseForPage(address, "", x, y, {
        _tag: "Home",
        home: this.homeMarks(address),
      });
  }

  private homeMarks(address: string) {
    const isHome = (url: string | undefined) =>
      Boolean(url?.trim()) && canonicalBrowserAddress(url!) === address;
    return {
      allProjects: isHome(this.preferences.homeUrl),
      project: isHome(this.project?.settings.browserDefaultUrl),
    };
  }

  /** The page can navigate while the menu is open, so the address is the one it opened for. */
  private async chooseForPage(
    url: string,
    name: string,
    x: number,
    y: number,
    menu: Extract<BrowserMenu, { _tag: "Page" | "Home" }>,
  ) {
    const project = this.project;
    const action = await this.showMenu(menu, x, y);
    if (!action) return;
    const forProject = action.endsWith("-project");
    if (forProject && !project) return;
    const scope = forProject ? project!.path : null;
    const marked = (marks: { allProjects: boolean; project: boolean }) =>
      forProject ? marks.project : marks.allProjects;
    if (action.startsWith("home-"))
      await this.preferences.change({
        _tag: "SetHome",
        scope,
        url: marked(menu.home) ? "" : url,
      });
    else if (menu._tag === "Page")
      await this.preferences.change(
        marked(menu.favorite)
          ? { _tag: "RemoveFavorite", scope, url }
          : { _tag: "AddFavorite", scope, favorite: { name, url } },
      );
  }

  async showFavoriteMenu(favorite: PlacedFavorite, x: number, y: number) {
    const { scope, url, index } = favorite;
    const project = this.project;
    const action = await this.showMenu(
      {
        _tag: "Favorite",
        scope: scope === null ? "allProjects" : "project",
        first: index === 0,
        last: index === this.favoritesIn(scope).length - 1,
      },
      x,
      y,
    );
    if (action === "rename") this.renaming = { scope, url };
    else if (action === "remove")
      await this.preferences.change({ _tag: "RemoveFavorite", scope, url });
    else if (action === "move-left") await this.moveFavorite(favorite, scope, index - 1);
    else if (action === "move-right") await this.moveFavorite(favorite, scope, index + 1);
    else if (action === "move-scope" && project) {
      const to = scope === null ? project.path : null;
      await this.moveFavorite(favorite, to, this.favoritesIn(to).length);
    }
  }

  moveFavorite({ scope, url }: PlacedFavorite, to: BrowserPreferencesScope, index: number) {
    return this.preferences.change({ _tag: "MoveFavorite", scope, url, to, index });
  }

  isRenaming({ scope, url }: PlacedFavorite) {
    return this.renaming?.scope === scope && this.renaming.url === url;
  }

  /** Without a name, or with the same one, the favorite keeps the name it has. */
  async finishRenaming(favorite: PlacedFavorite, value?: string) {
    if (!this.isRenaming(favorite)) return;
    this.renaming = undefined;
    const name = value?.trim();
    if (name && name !== favorite.name)
      await this.preferences.change({
        _tag: "RenameFavorite",
        scope: favorite.scope,
        url: favorite.url,
        name,
      });
  }

  private async showMenu(menu: BrowserMenu, x: number, y: number) {
    const projectName = this.project?.name;
    try {
      return await ClientContext.consume(this)!.electron.showBrowserMenu(
        {
          menu,
          x: Math.round(x),
          y: Math.round(y),
          ...(projectName ? { projectName } : undefined),
        },
        { signal: this.signal },
      );
    } catch (error) {
      if (!this.signal.aborted) this.setError(error);
      return undefined;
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
