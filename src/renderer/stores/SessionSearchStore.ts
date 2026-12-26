import { Store, computed } from "r-state-tree";
import { createSessionSearchIndex, searchSessions } from "../lib/session-search";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import { meaningfulSessionTitle, SESSION_NAME_UNAVAILABLE } from "../lib/session-source-label";

export type SessionSearchCatalogDemand = "active" | "all";

/** Sidebar-owned, ephemeral session picker. Searches the shared catalog rather
 * than visible rows, so collapsed families remain findable. */
export class SessionSearchStore extends Store<{
  catalog: SessionCatalogStore;
}> {
  mode: "closed" | "preview" | "active" = "closed";
  includeResolved = false;

  get open() {
    return this.mode !== "closed";
  }

  /** The Sessions the open picker searches, wherever the Sessions list stands. */
  get catalogDemand(): SessionSearchCatalogDemand | undefined {
    if (!this.open) return undefined;
    return this.includeResolved ? "all" : "active";
  }

  @computed
  get search() {
    const sessions = this.props.catalog.sessions.filter(
      (session) => session.resolved || this.props.catalog.visibleInSessionList(session.sessionId),
    );
    const index = createSessionSearchIndex(
      this.includeResolved ? sessions : sessions.filter((session) => !session.resolved),
    );
    return (query: string) =>
      searchSessions(index, query).map((session) => ({
        id: session.sessionId,
        label: meaningfulSessionTitle(session.title, session.sessionId) ?? SESSION_NAME_UNAVAILABLE,
        session,
      }));
  }

  show(mode: "preview" | "active" = "active") {
    this.includeResolved = false;
    this.mode = mode;
  }

  activatePreview() {
    if (this.mode === "preview") this.mode = "active";
  }

  dismissPreview() {
    if (this.mode === "preview") this.close();
  }

  close() {
    this.mode = "closed";
  }

  setIncludeResolved(includeResolved: boolean) {
    this.includeResolved = includeResolved;
  }

  select(id: string) {
    const session = this.props.catalog.find(id);
    if (
      this.mode !== "active" ||
      !session ||
      (session.resolved ? !this.includeResolved : !this.props.catalog.visibleInSessionList(id))
    )
      return false;
    this.close();
    return true;
  }
}
