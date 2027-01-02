import { Store, effect as reactiveEffect, untracked } from "r-state-tree";
import {
  canonicalPageAddress,
  GLOBAL_CHAT_PLACE,
  pageAddress,
  parsePageAddress,
  type ConversationPlace,
  type Place,
} from "../../contracts/application/page-address";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { AutomationId } from "../../contracts/automations/automation-data";
import type { WorkspaceNavigatorMode } from "../../contracts/application/workspace-navigator-mode";
import { describeError } from "../lib/error-details";
import type { PlaceMemory, Visit } from "../persistence/place-memory";
import type { ConnectionStore } from "./ConnectionStore";
import type { RootStore } from "./RootStore";

/** What the rest of the app asks of the browser's history. */
export interface BrowserHistoryControls {
  back(): void;
  forward(): void;
  /** The person signs out, so the next one here starts at the beginning. */
  forget(): void;
}

/** The browser's own history, as far as this app uses it. */
export interface BrowserHistory {
  address(): string;
  /** What this app wrote to the current entry, if it did. */
  visit(): Visit | undefined;
  push(state: Visit, address: string): void;
  replace(state: Visit, address: string): void;
  back(): void;
}

/** A catalog that never arrives must not keep the address waiting. */
const CATALOG_WAIT_MS = 10_000;
/** Safari refuses more than 100 history changes in 30 seconds, and positions change with every scroll. */
const READING_WAIT_MS = 1_000;
const BACK_WAIT_MS = 1_000;
const LIST_WAIT_MS = 3_000;

/** Thrown instead of showing a session that was resolved while nobody looked. */
class SessionResolved extends Error {}

/** What has to stay selected while the rest of a place opens. */
const subject = (place: Place) =>
  place.page === "conversation" || place.page === "automation-run" ? place.sessionId : place.page;

/** `next` is what stays when something on top of it closes: a panel, a side chat or a page. */
const uncovers = (from: Place, next: Place) => {
  if (from.page !== "conversation")
    return from.page !== "start" && from.page !== "automation-run" && next.page === "conversation";
  if (next.page !== "conversation" || next.sessionId !== from.sessionId) return false;
  const layers = (place: ConversationPlace) => [
    ...(place.sideChats ?? []),
    ...(place.subagent ? [place.subagent] : []),
    ...(place.todo ? [place.todo] : []),
    ...(place.panel ? [place.panel] : []),
    ...(place.automation ? [place.automation] : []),
  ];
  const under = layers(from);
  return layers(next).every((layer) => under.includes(layer));
};

/**
 * Keeps the browser's address and history in step with what Cake shows. The navigation Stores stay
 * the only source of truth: the address is derived from them, and an address that the browser asks
 * for (a reload, Back, Forward) is an ordinary navigation.
 */
export class BrowserHistoryStore extends Store<{
  root: RootStore;
  connection: ConnectionStore;
  browser: BrowserHistory;
  memory: PlaceMemory;
}> {
  /** The browser's current entry. */
  private entry: Visit = { address: pageAddress(GLOBAL_CHAT_PLACE) };
  /** An address that is being opened. Until then, only another choice or the panel changes it. */
  private following: { readonly subjects: Set<string> } | undefined;
  /** This Store asked the browser to go back, which happens later. */
  private goingBack: ReturnType<typeof setTimeout> | undefined;
  private started = false;
  private forgotten = false;

  private get root() {
    return this.props.root;
  }

  constructor(props: BrowserHistoryStore["props"]) {
    super(props);
    this.begin();
    this.effect(() => {
      void this.visit;
      // One action can change several Stores. The address says where they end up.
      queueMicrotask(() => this.commit());
    });
    this.effect(() => {
      const reading = this.reading;
      if (!reading) return;
      const timer = setTimeout(() => this.remember(), READING_WAIT_MS);
      return () => clearTimeout(timer);
    });
    this.effect(() => () => clearTimeout(this.goingBack));
  }

  /** The address of what the page shows, or is opening. */
  get address() {
    return this.following ? this.entry.address : this.visit.address;
  }

  /** What the Stores show now. */
  get place(): Place {
    const { appShellStore: shell, workspaceNavigatorStore: panel } = this.root;
    if (shell.workspace === "usage") return { page: "usage" };
    if (shell.workspace === "settings")
      return { page: "settings", section: this.root.settingsStore.activePage };
    if (shell.workspace === "artifact-library") return { page: "artifacts" };
    if (shell.workspace === "automation-form") {
      const automationId = this.root.automationsStore.editor.automation?.id;
      return { page: "automation-form", ...(automationId ? { automationId } : null) };
    }
    const active = shell.activeConversation;
    if (!active) return shell.workspace === "cake-chat" ? GLOBAL_CHAT_PLACE : { page: "start" };
    const { sessionId } = active;
    if (active.kind === "automation-session") return { page: "automation-run", sessionId };
    const todos = this.root.cakeChatCollectionStore.registry.find(sessionId)?.todos;
    const [todo, ...others] = todos?.focusedItemIds ?? [];
    return {
      page: "conversation",
      sessionId,
      ...this.layers(sessionId),
      ...(todo && !others.length ? { todo } : null),
      ...(panel.visible && !panel.inCompanion && !panel.showingWidget && panel.coversChat
        ? this.panel(panel.mode)
        : null),
    };
  }

  private panel(mode: WorkspaceNavigatorMode): Pick<ConversationPlace, "panel" | "automation"> {
    const automation = mode === "automations" ? this.root.automationsStore.openedId : undefined;
    return { panel: mode, ...(automation ? { automation } : null) };
  }

  private layers(sessionId: string): Pick<ConversationPlace, "sideChats" | "subagent"> {
    const target =
      this.root.workspaceSession?.conversationSessionStore.sideChatStore.target?.navigationTarget;
    if (!target || (target.kind !== "side-chat" && target.kind !== "subagent")) return {};
    const lineage = this.root.conversationNavigatorStore.lineageForTarget(target);
    const owner = lineage.findIndex((node) => node.target.sessionId === sessionId);
    const sideChats = lineage
      .slice(owner + 1)
      .flatMap((node) => (node.target.kind === "side-chat" ? [node.target.sessionId] : []));
    if (target.kind === "side-chat" && !sideChats.length) sideChats.push(target.sessionId);
    return {
      ...(sideChats.length ? { sideChats } : null),
      ...(target.kind === "subagent" && target.sessionId === (sideChats.at(-1) ?? sessionId)
        ? { subagent: target.handleId }
        : null),
    };
  }

  private chat(sessionId: string) {
    return (
      this.root.cakeChatCollectionStore.registry.find(sessionId) ??
      this.root.sessionRegistry.findSession(sessionId)
    )?.conversationSessionStore.chatStore;
  }

  private get reading() {
    const { place } = this;
    if (this.following || place.page !== "conversation") return undefined;
    return this.chat(place.sessionId)?.transcriptInteraction.transcriptScrollPosition;
  }

  private get visit() {
    const { place, root } = this;
    const address = pageAddress(place);
    if (place.page !== "conversation" || isCakeChatSessionId(place.sessionId)) return { address };
    const resolved = root.sessionMetadataStore.resolutionState(place.sessionId);
    const projectPath = root.workspaceProjectPath;
    const home = projectPath && root.cakeChatCollectionStore.projectChat(projectPath)?.sessionId;
    return {
      address,
      ...(home ? { home } : null),
      ...(resolved === undefined ? null : { live: !resolved }),
    };
  }

  /** Shows the right page before the connection is there. The address of this tab comes first. */
  private begin() {
    const { browser, memory } = this.props;
    const asked = canonicalPageAddress(browser.address());
    const kept = browser.visit();
    const known = memory.read(asked);
    const address = asked ?? canonicalPageAddress(known?.address ?? "");
    const { reading, ...visit }: Partial<Visit> = known && known.address === address ? known : {};
    this.entry = {
      ...visit,
      ...(kept?.address === address ? kept : null),
      address: address ?? this.entry.address,
    };
    browser.replace(this.entry, this.entry.address);
    const place = parsePageAddress(this.entry.address) ?? GLOBAL_CHAT_PLACE;
    const navigation = this.root.navigationStore;
    if (place.page === "settings") {
      this.root.settingsStore.selectPage(place.section);
      this.root.appShellStore.showSettings();
    } else if (place.page === "usage") this.root.appShellStore.showUsage();
    else if (place.page === "artifacts") this.root.appShellStore.showArtifactLibrary();
    else if (place.page === "automation-form") this.root.appShellStore.showAutomationForm();
    else if (place.page === "automations" || place.page === "automation-run")
      navigation.selectCakeChat(CAKE_CHAT_SESSION_ID);
    else if (place.page === "start") navigation.showEmptyWorkbench();
    else if (isCakeChatSessionId(place.sessionId)) {
      this.root.cakeChatCollectionStore.registry.load(place.sessionId);
      navigation.selectCakeChat(place.sessionId);
    } else navigation.selectProjectSession(place.sessionId);
    this.showPanel(place);
    if (place.page === "conversation" && reading) this.restoreReading(place.sessionId, reading);
    this.following = { subjects: new Set([subject(place), subject(this.place)]) };
  }

  /** Opens the page's place, once Cake is connected. */
  start() {
    if (this.started) return;
    this.started = true;
    // Something else was chosen meanwhile.
    if (this.following) void this.follow(this.entry);
  }

  /** Back, Forward, or an address typed into this page. */
  popped() {
    const { browser } = this.props;
    const asked = this.goingBack === undefined;
    clearTimeout(this.goingBack);
    this.goingBack = undefined;
    const address = canonicalPageAddress(browser.address()) ?? pageAddress(GLOBAL_CHAT_PLACE);
    const entry = browser.visit();
    this.entry = entry?.address === address ? entry : { address };
    if (!asked || address === pageAddress(this.place)) {
      // Closing the panel does not stop the chat under it from opening.
      if (asked) this.following = undefined;
      this.commit();
    } else void this.follow(this.entry);
  }

  forget() {
    this.forgotten = true;
    this.props.memory.clear();
  }

  /** The page may be gone after this. */
  remember() {
    if (this.following || this.forgotten) return;
    const { reading } = this;
    this.props.memory.write({ ...this.entry, ...(reading ? { reading } : null) });
  }

  private commit() {
    if (this.signal.aborted || this.goingBack !== undefined) return;
    const { place, visit, entry } = this;
    const leftUnopened = this.following !== undefined;
    if (this.following?.subjects.has(subject(place))) return this.commitPanel(place);
    this.following = undefined;
    const { browser } = this.props;
    if (visit.address === entry.address) {
      const next = { ...entry, ...visit };
      if (next.home === entry.home && next.live === entry.live) return;
      this.entry = next;
      browser.replace(next, next.address);
    } else {
      const previous = parsePageAddress(entry.address) ?? GLOBAL_CHAT_PLACE;
      const ended = !leftUnopened && this.ended(previous, entry);
      if (entry.from === visit.address && (ended || uncovers(previous, place)))
        return this.goBack();
      // Settings is one page with tabs, and an entry that ended is no place to go back to.
      if (ended || (previous.page === "settings" && place.page === "settings")) {
        this.entry = { ...visit, ...(entry.from ? { from: entry.from } : null) };
        browser.replace(this.entry, visit.address);
      } else {
        this.entry = { ...visit, from: entry.address };
        browser.push(this.entry, visit.address);
      }
    }
    this.remember();
  }

  /** The panel can open and close over a chat that is still opening. */
  private commitPanel(place: Place) {
    const { entry } = this;
    const opening = parsePageAddress(entry.address);
    if (place.page !== "conversation" || opening?.page !== "conversation") return;
    const { panel: before, automation: automationBefore, ...chat } = opening;
    const { panel, automation } = place;
    const address = pageAddress({
      ...chat,
      ...(panel ? { panel } : null),
      ...(automation ? { automation } : null),
    });
    if (address === entry.address) return;
    const opened =
      (place.panel && !before) || (automation && !automationBefore && panel === before);
    if (opened) {
      this.entry = { address, from: entry.address };
      this.props.browser.push(this.entry, address);
    } else if (entry.from === address) this.goBack();
    else {
      this.entry = { ...entry, address };
      this.props.browser.replace(this.entry, address);
    }
  }

  private goBack() {
    this.goingBack = setTimeout(() => {
      this.goingBack = undefined;
      this.commit();
    }, BACK_WAIT_MS);
    this.props.browser.back();
  }

  /** The session of this entry was resolved, deleted or replaced while it was open. */
  private ended(place: Place, visit: Visit) {
    if (place.page !== "conversation" || isCakeChatSessionId(place.sessionId)) return false;
    const { sessionId } = place;
    const resolved = this.root.sessionMetadataStore.resolutionState(sessionId);
    return resolved === undefined
      ? !this.root.sessionRegistry.findTarget(sessionId)
      : resolved && visit.live === true;
  }

  private async follow(visit: Visit) {
    const place = parsePageAddress(visit.address) ?? GLOBAL_CHAT_PLACE;
    const request = { subjects: new Set([subject(this.place), subject(place)]) };
    this.following = request;
    const current = () => this.following === request && !this.signal.aborted;
    try {
      await this.reach(place, visit, request.subjects, current);
    } catch (error) {
      // Which Project Chats there are arrives after the page.
      const { catalog } = this.root.cakeChatCollectionStore.props;
      await this.until(() => catalog.loaded || undefined, current);
      if (current()) await this.showHome(place, visit, request.subjects, error);
    }
    if (!current()) return;
    this.following = undefined;
    // This entry now says where the page really is, also when that is somewhere else.
    const { visit: landed, entry } = this;
    this.entry = {
      ...(landed.address === entry.address ? entry : entry.from ? { from: entry.from } : null),
      ...landed,
    };
    this.props.browser.replace(this.entry, this.entry.address);
    this.remember();
  }

  private async reach(place: Place, visit: Visit, subjects: Set<string>, current: () => boolean) {
    const { root } = this;
    const navigation = root.navigationStore;
    this.showPanel(place);
    if (place.page === "settings") {
      root.settingsStore.selectPage(place.section);
      navigation.showSettings();
    } else if (place.page === "usage") navigation.showUsage();
    else if (place.page === "artifacts") navigation.showArtifactLibrary();
    else if (place.page === "start") navigation.showEmptyWorkbench();
    else if (
      place.page === "automations" ||
      place.page === "automation-form" ||
      place.page === "automation-run"
    )
      await this.reachAutomations(place, subjects, current);
    else {
      if (isCakeChatSessionId(place.sessionId)) await this.reachPermanentChat(place, current);
      else await this.reachSession(place, visit, current);
      if (current()) await this.reachLayers(place, current);
    }
  }

  /** Cake Chat lists the automations of every project, so it can show any of them. */
  private async reachAutomations(
    place: Extract<Place, { page: "automations" | "automation-form" | "automation-run" }>,
    subjects: Set<string>,
    current: () => boolean,
  ) {
    const { navigationStore: navigation, automationsStore } = this.root;
    const { catalog } = automationsStore;
    const showTab = async () => {
      subjects.add(CAKE_CHAT_SESSION_ID);
      await navigation.openGlobalChat();
      if (current()) navigation.showAutomations();
    };
    if (place.page === "automations") await showTab();
    await this.until(() => catalog.loaded || undefined, current);
    if (!current()) return;
    if (place.page === "automation-run") {
      if (navigation.openAutomationSession(place.sessionId)) return;
      await showTab();
      if (current()) this.say("Run no longer available", "Showing your automations.");
      return;
    }
    if (!place.automationId) {
      if (place.page === "automation-form") navigation.createAutomation();
      return;
    }
    const automation = catalog.automations.find((item) => item.id === place.automationId);
    if (automation?.id) {
      if (place.page === "automations") automationsStore.select(automation.id);
      else await navigation.editAutomation(automation.id);
      return;
    }
    if (place.page === "automation-form") await showTab();
    if (current()) this.say("Automation no longer available", "Showing your automations.");
  }

  private async reachPermanentChat(
    { sessionId, sideChats, subagent, todo }: ConversationPlace,
    current: () => boolean,
  ) {
    const collection = this.root.cakeChatCollectionStore;
    const chat = collection.registry.load(sessionId);
    const sideChat = chat.conversationSessionStore.sideChatStore;
    if (sideChat.target && !sideChats && !subagent) sideChat.close();
    if (!todo && (chat.todos.focusedItemIds.length || chat.todos.openSubject))
      chat.todos.clearFocus();
    await this.root.navigationStore.openCakeChat(sessionId);
    if (!current()) return;
    if (sessionId !== CAKE_CHAT_SESSION_ID) {
      const { catalog } = collection.props;
      await this.until(() => catalog.loaded || undefined, current);
      if (current() && catalog.loaded && !catalog.find(sessionId))
        throw new Error("Cake could not find the project of this chat.");
    }
    if (!todo || !current() || chat.todos.focusedItemIds.includes(todo)) return;
    // The lists arrive after the page. A to-do that is in none of them can be in an archive.
    const found = await this.until(() => chat.todos.listed(todo), current, LIST_WAIT_MS);
    if (!current()) return;
    const { scope, item } = found ?? (await chat.todos.find(todo)) ?? {};
    if (!current()) return;
    if (item) chat.todos.selectConversation(todo, item, scope);
    else this.say("To-do no longer available", "Showing all messages.");
  }

  private async reachSession(
    { sessionId, sideChats, subagent }: ConversationPlace,
    visit: Visit,
    current: () => boolean,
  ) {
    const { root } = this;
    const sideChat =
      root.sessionRegistry.findSession(sessionId)?.conversationSessionStore.sideChatStore;
    if (sideChat?.target && !sideChats && !subagent) sideChat.close();
    while (current()) {
      try {
        await root.navigationStore.openSession(sessionId);
        // Opening already looks up the session. A second lookup would supersede that read
        // before it can supply the working directory on a cold start.
        if (visit.live && current() && root.sessionCatalogStore.find(sessionId)?.resolved)
          throw new SessionResolved();
        if (this.props.connection.connected || root.sessionRegistry.findSession(sessionId)) return;
        await this.props.connection.whenConnected(this.signal);
      } catch (error) {
        if (!current() || error instanceof SessionResolved) throw error;
        const outbox = root.client.outbox;
        if (!this.props.connection.connected)
          await this.props.connection.whenConnected(this.signal);
        // Its first message is what creates it, and that is still on its way.
        else if (outbox?.keeps(sessionId))
          await this.until(() => !outbox.keeps(sessionId) || undefined, current, null);
        else throw error;
      }
    }
  }

  private async reachLayers(place: ConversationPlace, current: () => boolean) {
    const { navigationStore: navigation, discussionNavigationStore: discussions } = this.root;
    let owner = place.sessionId;
    for (const sideChat of place.sideChats ?? []) {
      const catalog = this.root.props.projection.discussionCatalog(owner);
      const target = await this.until(() => {
        const found = discussions.targetForSession(sideChat);
        return found ?? (catalog.metadataLoaded ? null : undefined);
      }, current);
      if (!current()) return;
      if (!target)
        return this.say("Side chat no longer available", "Showing the chat it belongs to.");
      await navigation.openConversationTarget(target);
      if (!current()) return;
      owner = sideChat;
    }
    if (!place.subagent) return;
    try {
      await navigation.openConversationTarget({
        kind: "subagent",
        sessionId: owner,
        handleId: place.subagent,
      });
    } catch {
      if (current()) this.say("Subagent no longer available", "Showing the chat it belongs to.");
    }
  }

  private async showHome(place: Place, visit: Visit, subjects: Set<string>, error: unknown) {
    const { root } = this;
    const chats = root.cakeChatCollectionStore;
    const sessionId = place.page === "conversation" ? place.sessionId : undefined;
    const projectPath = sessionId && root.sessionCatalogStore.find(sessionId)?.projectPath;
    const home = [visit.home, projectPath && chats.projectChat(projectPath)?.sessionId].find(
      (id) => id && id !== sessionId && chats.summaries.some((chat) => chat.sessionId === id),
    );
    this.say(
      error instanceof SessionResolved
        ? "Session was resolved"
        : sessionId && isCakeChatSessionId(sessionId)
          ? "Project Chat no longer available"
          : "Session no longer available",
      home ? "Showing its Project Chat." : "Showing Cake Chat.",
      error instanceof SessionResolved ? undefined : describeError(error).message,
    );
    subjects.add(home ?? CAKE_CHAT_SESSION_ID);
    const opening = home
      ? root.navigationStore.openCakeChat(home)
      : root.navigationStore.openGlobalChat();
    if (sessionId && !isCakeChatSessionId(sessionId)) {
      root.appShellStore.removeSessionsFromHistory([sessionId]);
      root.sessionLayoutStore.removeSessions([sessionId]);
    }
    await opening;
  }

  private say(title: string, message: string, details?: string) {
    this.root.toastStore.show({ title, message, ...(details ? { details } : null) });
  }

  private showPanel(place: Place) {
    const panel = this.root.workspaceNavigatorStore;
    if (!panel.coversChat) return;
    if (place.page !== "conversation" || !place.panel) return panel.close();
    if (place.panel === "automations") {
      const { automationsStore } = this.root;
      if (place.automation) automationsStore.select(AutomationId.make(place.automation));
      else automationsStore.showList();
    }
    panel.show(place.panel);
  }

  /** The transcript reads its position when it first has messages, so it has to be there before. */
  private restoreReading(sessionId: string, reading: NonNullable<Visit["reading"]>) {
    let restored = false;
    this.effect(() => {
      const chat = restored ? undefined : this.chat(sessionId);
      if (!chat) return;
      restored = true;
      untracked(() => chat.transcriptInteraction.setTranscriptScrollPosition(reading));
    });
  }

  /** The first value other than undefined, or undefined after `limit` or when no longer needed. */
  private until<Value>(
    read: () => Value | undefined,
    current: () => boolean,
    limit: number | null = CATALOG_WAIT_MS,
  ): Promise<Value | undefined> {
    return new Promise((resolve) => {
      let dispose: (() => void) | undefined;
      let done = false;
      const finish = (value: Value | undefined) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.signal.removeEventListener("abort", abort);
        queueMicrotask(() => dispose?.());
        resolve(value);
      };
      const abort = () => finish(undefined);
      const timer = limit === null ? undefined : setTimeout(abort, limit);
      this.signal.addEventListener("abort", abort, { once: true });
      dispose = reactiveEffect(() => {
        const value = read();
        if (value !== undefined || !current()) finish(value);
      });
    });
  }
}
