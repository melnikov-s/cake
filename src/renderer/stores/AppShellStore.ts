import { Store, observable, snapshot } from "r-state-tree";
import {
  isCakeChatSessionId,
  isProjectChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { boundNavigationHistory } from "../lib/navigation-history";
import { SessionMetadataContext } from "./context/SessionMetadataContext";

export type AppSurface =
  | "workbench"
  | "cake-chat"
  | "usage"
  | "artifact-library"
  | "settings"
  | "automation-form"
  | "automation-session";
export type ConversationWorkspace =
  | "home"
  | "project-sessions"
  | "cake-chat"
  | "automation-sessions";

export type WindowConversationSelection =
  | { kind: "automation-session"; sessionId: string }
  | { kind: "project-session"; sessionId: string }
  | { kind: "cake-chat"; sessionId: string };

export type AppSelection =
  | { kind: "automation-form" }
  | { kind: "automation-session"; sessionId: string }
  | { kind: "workbench" }
  | { kind: "project-session"; sessionId: string }
  | { kind: "cake-chat"; sessionId?: string }
  | { kind: "usage" }
  | { kind: "artifact-library" }
  | { kind: "settings" };

/** One visited conversation in the window's back/forward session history. */
export type SessionHistoryEntry =
  | { kind: "automation-session"; sessionId: string }
  | { kind: "project-session"; sessionId: string }
  | { kind: "cake-chat"; sessionId: string };

/** Owns the exclusive window destination and visits, never the layouts' retained sessions. */
export interface AppShellStoreProps {
  focusedSessionId(
    workspace: "project-sessions" | "cake-chat" | "automation-sessions",
  ): string | undefined;
  automationSessionResolved?(sessionId: string): boolean;
  onProjectSessionResolved?(sessionId: string, projectPath: string | undefined): void;
  onProjectSessionSelectionChanged(current: string | undefined, previous: string | undefined): void;
}

const sameSessionEntry = (left: SessionHistoryEntry, right: SessionHistoryEntry) =>
  left.kind === right.kind && left.sessionId === right.sessionId;

export class AppShellStore extends Store<AppShellStoreProps> {
  /** Explicit sidebar/pane pointer or keyboard interaction, never programmatic navigation/focus. */
  @snapshot lastInteractedConversation:
    | Exclude<WindowConversationSelection, { kind: "automation-session" }>
    | undefined;

  // Keep visits independent of history's forward branch. Cold background signals
  // carry membership and activity but no titles until the session list is opened.
  @snapshot readonly recentVisits: { sessionId: string; title?: string }[] = observable([]);

  /** Opened, or being opened, by stepping through Recents; landing there keeps the order. */
  steppedRecent: string | undefined;

  /** Removed while open: only leaving and opening it again may make it recent. */
  private removedRecent: { sessionId: string; left: boolean } | undefined;

  /** Forgets the visit alone; the conversation, its selection and history are untouched. */
  removeRecent(sessionId: string) {
    const index = this.recentVisits.findIndex((visit) => visit.sessionId === sessionId);
    if (index >= 0) this.recentVisits.splice(index, 1);
    if (this.activeConversation?.sessionId === sessionId)
      this.removedRecent = { sessionId, left: false };
  }

  updateRecentTitle(sessionId: string, title: string) {
    const index = this.recentVisits.findIndex((visit) => visit.sessionId === sessionId);
    if (index >= 0) this.recentVisits[index] = { sessionId, title };
  }

  private rememberVisit(entry: SessionHistoryEntry) {
    if (entry.kind === "automation-session") return;
    const { sessionId } = entry;
    const metadata = this.metadata;
    if (
      entry.kind === "cake-chat"
        ? !isProjectChatSessionId(sessionId)
        : !metadata.isUserSession(sessionId) || metadata.resolutionState(sessionId) === true
    )
      return;
    const index = this.recentVisits.findIndex((visit) => visit.sessionId === sessionId);
    const title =
      entry.kind === "project-session"
        ? (metadata.sessionTitle(sessionId) ?? this.recentVisits[index]?.title)
        : undefined;
    if (index === 0 && title === this.recentVisits[0]?.title) return;
    if (index >= 0) this.recentVisits.splice(index, 1);
    this.recentVisits.unshift(title ? { sessionId, title } : { sessionId });
    // Allow filtering retired or unavailable visits before the visible limit.
    this.recentVisits.splice(50);
  }

  /**
   * Passive interaction (scrolling, or a key that may only navigate) never reorders Recents.
   * It can still add a conversation that was not yet eligible when it opened.
   */
  recordConversationInteraction(
    target: WindowConversationSelection,
    { passive = false }: { passive?: boolean } = {},
  ) {
    if (
      this.activeConversation?.sessionId === target.sessionId &&
      !(passive && this.recentVisits.some((visit) => visit.sessionId === target.sessionId))
    )
      this.promoteActiveConversation();
    // Every keystroke and scroll reports here; repeating the target is not a change to save.
    const last = this.lastInteractedConversation;
    if (target.kind !== "automation-session" && !(last && sameSessionEntry(last, target)))
      this.lastInteractedConversation = { ...target };
  }

  /** The user typed, sent or clicked in the open conversation, so it becomes the most recent. */
  promoteActiveConversation() {
    const active = this.activeConversation;
    if (!active) return;
    // Acting here must not promote an item that is still opening.
    if (this.steppedRecent === active.sessionId) this.steppedRecent = undefined;
    if (this.removedRecent?.sessionId !== active.sessionId) this.rememberVisit(active);
  }

  /** Like clicking the item, this is an explicit choice; unlike it, the order stays. */
  stepToRecent(sessionId: string) {
    this.steppedRecent = sessionId;
    this.lastInteractedConversation = {
      kind: isCakeChatSessionId(sessionId) ? "cake-chat" : "project-session",
      sessionId,
    };
  }

  @snapshot readonly navigationVersion = 4;
  workspace: ConversationWorkspace | "usage" | "settings" | "artifact-library" | "automation-form" =
    "cake-chat";
  /** The layout cursor owns the identity. Remember which layout to uncover, even in Settings. */
  @snapshot private returnWorkspace: ConversationWorkspace = "cake-chat";

  get savedProjectConversation() {
    return this.returnWorkspace === "project-sessions"
      ? this.props.focusedSessionId("project-sessions")
      : undefined;
  }

  get applicationSurface() {
    const workspace = this.workspace;
    return workspace === "usage" || workspace === "settings" || workspace === "artifact-library"
      ? workspace
      : undefined;
  }

  get activeConversation(): WindowConversationSelection | undefined {
    const { workspace } = this;
    return workspace === "usage" ||
      workspace === "settings" ||
      workspace === "artifact-library" ||
      workspace === "automation-form"
      ? undefined
      : this.conversationIn(workspace);
  }

  private conversationIn(
    workspace: ConversationWorkspace,
  ): WindowConversationSelection | undefined {
    if (workspace === "home") return undefined;
    const sessionId = this.props.focusedSessionId(workspace);
    return sessionId
      ? {
          kind:
            workspace === "automation-sessions"
              ? "automation-session"
              : workspace === "cake-chat" || isCakeChatSessionId(sessionId)
                ? "cake-chat"
                : "project-session",
          sessionId,
        }
      : undefined;
  }

  /** Settings retain their originating scope without making a hidden conversation active. */
  get settingsConversation(): WindowConversationSelection | undefined {
    return this.workspace === "settings" ? this.conversationIn(this.returnWorkspace) : undefined;
  }

  /** What the Workspace belongs to, also while a form takes the place of the conversation. */
  get scope() {
    const workspace = this.workspace === "automation-form" ? this.returnWorkspace : this.workspace;
    return {
      workspace,
      conversation:
        this.workspace === "automation-form"
          ? this.conversationIn(this.returnWorkspace)
          : this.activeConversation,
    };
  }

  /** The artifact library is the only application surface beside the left bar. */
  get coversLeftBar() {
    return this.applicationSurface !== undefined && this.applicationSurface !== "artifact-library";
  }

  get selection(): AppSelection {
    if (this.applicationSurface) return { kind: this.applicationSurface };
    if (this.workspace === "automation-form") return { kind: "automation-form" };
    return (
      this.activeConversation ?? {
        kind: this.workspace === "cake-chat" ? "cake-chat" : "workbench",
      }
    );
  }
  @snapshot private readonly sessionHistory: SessionHistoryEntry[] = observable([]);
  @snapshot private sessionHistoryCursor = -1;
  projectVisitVersion = 0;
  private pendingTraversal: { entry: SessionHistoryEntry; cursor: number } | undefined;

  private get metadata() {
    return SessionMetadataContext.consume(this)!;
  }

  constructor(props: AppShellStore["props"]) {
    super(props);
    // Register only when normal application consumers have realized this child.
    if (import.meta.hot && !import.meta.env.SSR && import.meta.env.MODE !== "test")
      this.effect(() => {
        void import("../dev/inspector").then(({ registerRoot }) =>
          registerRoot("AppShell", this, this.signal),
        );
      });
    this.reaction(
      () => (this.selection.kind === "project-session" ? this.selection.sessionId : undefined),
      (current, previous) => {
        this.projectVisitVersion++;
        this.props.onProjectSessionSelectionChanged(current, previous);
      },
    );
    this.reaction(
      () => this.activeConversation?.sessionId,
      (active) => {
        const removed = this.removedRecent;
        if (!removed || active === removed.sessionId) return;
        // Returning from an application view uncovers the conversation without opening it.
        this.removedRecent = active ? undefined : { ...removed, left: true };
      },
    );
    this.reaction(
      () => {
        const active = this.activeConversation;
        if (active?.kind !== "project-session" && active?.kind !== "automation-session")
          return undefined;
        return {
          ...active,
          resolved:
            active.kind === "automation-session"
              ? this.props.automationSessionResolved?.(active.sessionId)
              : this.metadata.resolutionState(active.sessionId),
          projectPath:
            active.kind === "project-session"
              ? this.metadata.projectPath(active.sessionId)
              : undefined,
        };
      },
      (current, previous) => {
        if (
          !current ||
          !previous ||
          current.kind !== previous.kind ||
          current.sessionId !== previous.sessionId
        )
          return;
        // Only a known live selection becoming resolved is a retirement. Opening an
        // archive (or first learning its state) remains an intentional history view.
        if (
          current.kind === "project-session" &&
          previous.resolved === false &&
          current.resolved === true
        )
          this.props.onProjectSessionResolved?.(
            current.sessionId,
            previous.projectPath ?? current.projectPath,
          );
        else if (previous.resolved === true && current.resolved === false)
          this.recordCurrentConversationVisit();
      },
    );
  }

  get surface(): AppSurface {
    if (this.selection.kind === "automation-form") return "automation-form";
    if (this.selection.kind === "automation-session") return "automation-session";
    if (this.selection.kind === "usage") return "usage";
    if (this.selection.kind === "settings") return "settings";
    if (this.selection.kind === "artifact-library") return "artifact-library";
    if (this.selection.kind === "cake-chat") return "cake-chat";
    return "workbench";
  }

  replaceProjectSession(from: string, to: string) {
    const recent = this.recentVisits.findIndex((visit) => visit.sessionId === from);
    if (recent >= 0) this.recentVisits[recent] = { ...this.recentVisits[recent]!, sessionId: to };
    if (
      this.lastInteractedConversation?.kind === "project-session" &&
      this.lastInteractedConversation.sessionId === from
    )
      this.lastInteractedConversation = { kind: "project-session", sessionId: to };
    for (let index = 0; index < this.sessionHistory.length; index++) {
      const entry = this.sessionHistory[index]!;
      if (entry.kind === "project-session" && entry.sessionId === from)
        this.sessionHistory[index] = { ...entry, sessionId: to };
    }
    if (
      this.pendingTraversal?.entry.kind === "project-session" &&
      this.pendingTraversal.entry.sessionId === from
    )
      this.pendingTraversal = {
        ...this.pendingTraversal,
        entry: { kind: "project-session", sessionId: to },
      };
  }

  get canGoBack() {
    return this.historyCursorInDirection(-1) !== undefined;
  }

  get canGoForward() {
    return this.historyCursorInDirection(1) !== undefined;
  }

  /** Steps the history cursor back to the next unresolved entry. */
  goBack(): SessionHistoryEntry | undefined {
    const cursor = this.historyCursorInDirection(-1);
    if (cursor === undefined) return undefined;
    return this.traverseTo(cursor);
  }

  /** Steps the history cursor forward to the next unresolved entry. */
  goForward(): SessionHistoryEntry | undefined {
    const cursor = this.historyCursorInDirection(1);
    if (cursor === undefined) return undefined;
    return this.traverseTo(cursor);
  }

  private traverseTo(cursor: number) {
    const entry = this.sessionHistory[cursor]!;
    const active = this.activeConversation;
    if (active && sameSessionEntry(active, entry)) {
      // Scoped history can contain consecutive visits to the visible session.
      // It has already landed; a metadata lookup must not hold its cursor back.
      this.sessionHistoryCursor = cursor;
      this.pendingTraversal = undefined;
    } else this.pendingTraversal = { entry, cursor };
    return entry;
  }

  /** Coordinates pane-local traversal with this window's visit history.
   * The cursor commits only when the actual target selection lands.
   */
  prepareProjectSessionTraversal(sessionId: string, direction: -1 | 1) {
    const entry: SessionHistoryEntry = {
      kind: isCakeChatSessionId(sessionId) ? "cake-chat" : "project-session",
      sessionId,
    };
    const cursor = this.historyCursorInDirection(direction, entry);
    this.pendingTraversal = cursor === undefined ? undefined : { entry, cursor };
  }

  private historyCursorInDirection(
    direction: -1 | 1,
    target?: SessionHistoryEntry,
  ): number | undefined {
    for (
      let cursor = this.sessionHistoryCursor + direction;
      cursor >= 0 && cursor < this.sessionHistory.length;
      cursor += direction
    ) {
      const entry = this.sessionHistory[cursor]!;
      if (target && !sameSessionEntry(entry, target)) continue;
      if (
        entry.kind === "automation-session"
          ? !this.props.automationSessionResolved?.(entry.sessionId)
          : entry.kind === "cake-chat" || this.metadata.isResolved(entry.sessionId) !== true
      )
        return cursor;
    }
    return undefined;
  }

  /**
   * Drops every history entry for the given sessions. Returns the nearest retained entry when
   * the current conversation was removed so the caller can navigate there.
   */
  removeSessionsFromHistory(sessionIds: readonly string[]): SessionHistoryEntry | undefined {
    const removedIds = new Set(sessionIds);
    for (let index = this.recentVisits.length - 1; index >= 0; index--)
      if (removedIds.has(this.recentVisits[index]!.sessionId)) this.recentVisits.splice(index, 1);
    if (this.pendingTraversal && removedIds.has(this.pendingTraversal.entry.sessionId))
      this.pendingTraversal = undefined;
    const cursor = this.sessionHistoryCursor;
    const current = this.sessionHistory[cursor];
    const activeConversationRemoved =
      this.activeConversation !== undefined && removedIds.has(this.activeConversation.sessionId);
    const currentRemoved =
      activeConversationRemoved || (current !== undefined && removedIds.has(current.sessionId));
    const kept: SessionHistoryEntry[] = [];
    let keptBeforeCursor = 0;
    for (let index = 0; index < this.sessionHistory.length; index += 1) {
      const entry = this.sessionHistory[index]!;
      if (removedIds.has(entry.sessionId)) continue;
      const previous = kept.at(-1);
      if (previous && sameSessionEntry(previous, entry)) continue;
      if (index < cursor) keptBeforeCursor += 1;
      kept.push(entry);
    }
    this.sessionHistory.splice(0, this.sessionHistory.length, ...kept);
    this.sessionHistoryCursor =
      kept.length === 0 ? -1 : Math.min(keptBeforeCursor, kept.length - 1);
    return currentRemoved ? this.sessionHistory[this.sessionHistoryCursor] : undefined;
  }

  selectWorkspace(workspace: ConversationWorkspace) {
    this.workspace = workspace;
    this.returnWorkspace = workspace;
  }

  returnToConversation() {
    if (this.applicationSurface || this.workspace === "automation-form")
      this.selectWorkspace(this.returnWorkspace);
  }

  /** In place of the conversation, with the left bar and the Workspace beside it. */
  showAutomationForm() {
    this.workspace = "automation-form";
  }

  showArtifactLibrary() {
    this.workspace = "artifact-library";
  }

  showUsage() {
    this.workspace = "usage";
  }

  showSettings() {
    this.workspace = "settings";
  }

  /** Records the landed layout selection, excluding archived Project Session previews. */
  recordCurrentConversationVisit() {
    const entry = this.activeConversation;
    if (!entry) return;
    if (entry.kind === "project-session" && this.metadata.isResolved(entry.sessionId)) return;
    if (
      entry.kind === "automation-session" &&
      this.props.automationSessionResolved?.(entry.sessionId)
    )
      return;
    if (this.removedRecent?.sessionId !== entry.sessionId || this.removedRecent.left) {
      this.removedRecent = undefined;
      if (this.steppedRecent !== entry.sessionId) {
        this.steppedRecent = undefined;
        this.rememberVisit(entry);
      }
    }
    this.recordSessionVisit(entry);
  }

  /**
   * Records a visit to the top of the history, truncating any forward branch. A pending
   * traversal commits once its target selection actually lands; any other selection
   * cancels the traversal and records normally.
   */
  private recordSessionVisit(entry: SessionHistoryEntry) {
    const traversal = this.pendingTraversal;
    this.pendingTraversal = undefined;
    if (traversal && sameSessionEntry(traversal.entry, entry)) {
      this.sessionHistoryCursor = traversal.cursor;
      return;
    }
    const current = this.sessionHistory[this.sessionHistoryCursor];
    if (current && sameSessionEntry(current, entry)) return;
    this.sessionHistory.splice(this.sessionHistoryCursor + 1);
    this.sessionHistory.push(entry);
    const { entries, cursor } = boundNavigationHistory(
      this.sessionHistory,
      this.sessionHistory.length - 1,
    );
    this.sessionHistory.splice(0, this.sessionHistory.length - entries.length);
    this.sessionHistoryCursor = cursor;
  }
}
