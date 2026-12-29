import { computed, Store } from "r-state-tree";
import {
  CAKE_CHAT_SESSION_ID,
  isProjectChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { defaultRecentCount } from "../../utils/left-toolbar-preferences";
import { ClientContext } from "./context/ClientContext";
import type { AppShellStore } from "./AppShellStore";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { ProjectCatalogStore } from "./ProjectCatalogStore";
import type { CakeChatCollectionStore } from "./CakeChatCollectionStore";
import type { LeftToolbarSettingsStore } from "./LeftToolbarSettingsStore";

export type RecentDestination =
  | { kind: "project"; sessionId: string; path: string }
  | { kind: "session"; sessionId: string; path: string; title: string };

/** Project visit order onto live membership, without observing activity timestamps. */
export class ProjectRailStore extends Store<{
  shell: AppShellStore;
  catalog: SessionCatalogStore;
  projects: ProjectCatalogStore;
  chats: CakeChatCollectionStore;
  toolbar: LeftToolbarSettingsStore;
}> {
  constructor(props: ProjectRailStore["props"]) {
    super(props);
    // Its button is gone then, and it must not open again with the left bar.
    this.effect(() => {
      if (this.props.shell.coversLeftBar) this.sharingOpen = false;
    });
  }

  @computed get recents(): RecentDestination[] {
    const { shell, catalog, projects, chats, toolbar } = this.props;
    const count = toolbar.preferences.recentCount ?? defaultRecentCount;
    const rows: RecentDestination[] = [];
    for (const { sessionId, title } of shell.recentVisits) {
      if (rows.length >= count) break;
      // Older window snapshots include the now-pinned global chat.
      if (sessionId === CAKE_CHAT_SESSION_ID) continue;
      if (isProjectChatSessionId(sessionId)) {
        const path = chats.summaries.find((chat) => chat.sessionId === sessionId)?.projectPath;
        if (path && projects.find(path)) rows.push({ kind: "project", sessionId, path });
      } else {
        const path = catalog.backgroundSession(sessionId)?.projectPath;
        if (
          path &&
          projects.find(path) &&
          !catalog.isResolving(sessionId) &&
          catalog.isUserSession(sessionId) &&
          catalog.resolutionState(sessionId) === false
        )
          rows.push({
            kind: "session",
            sessionId,
            path,
            title: catalog.find(sessionId)?.title || title || "Session",
          });
      }
    }
    return rows;
  }

  /** Session tiles have no other rail action; the session list owns the session's own menu. */
  async showRecentSessionMenu(sessionId: string, x: number, y: number) {
    const result = await ClientContext.consume(this)!.electron.showSessionContextMenu(
      { sessionId, x, y, resolved: false, recent: true },
      { signal: this.signal },
    );
    if (result?.action === "remove-from-recents") this.props.shell.removeRecent(sessionId);
  }

  overlayRight = 0;
  revealed = false;
  sharingOpen = false;

  setRevealed(revealed: boolean) {
    this.revealed = revealed;
  }

  setSharingOpen(open: boolean) {
    this.sharingOpen = open;
  }

  setOverlayRight(right: number) {
    this.overlayRight = right;
  }
}
