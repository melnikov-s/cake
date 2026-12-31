import { transient, Model, child, findModelById, observable } from "r-state-tree";
import { SessionSignals } from "./SessionSignals";
import { SessionSummary } from "./SessionSummary";

/** Passive authoritative Project Session catalog projection. */
export class SessionCatalog extends Model {
  @child(SessionSummary) sessions: SessionSummary[] = observable([]);
  @child(SessionSignals) signals = SessionSignals.create();
  readonly resolvedHasMoreByProject: Record<string, boolean> = observable({});
  readonly resolvedTotalByProject: Record<string, number> = observable({});

  /** Only outstanding exact reads need bookkeeping, including reads for absent rows. */
  @transient private readonly lookups = observable(new Map<string, symbol>());

  /** Navigation and the selected conversation can overlap while opening the same archive. */
  @transient private readonly archiveReaders = observable(
    new Map<string, { count: number; outsidePage?: SessionSummary }>(),
  );

  retainArchiveSummary(sessionId: string) {
    const reader = this.archiveReaders.get(sessionId) ?? { count: 0 };
    reader.count++;
    this.archiveReaders.set(sessionId, reader);
    return () => {
      if (--reader.count) return;
      this.archiveReaders.delete(sessionId);
      // Only evict the same summary if no later page, restoration or deletion took its place.
      if (!reader.outsidePage) return;
      const index = this.sessions.indexOf(reader.outsidePage);
      if (index >= 0 && reader.outsidePage.resolved) this.sessions.splice(index, 1);
    };
  }

  /** Keep an exact preview outside a partial archive, but yield to a complete snapshot. */
  keepArchiveSummary(session: SessionSummary, outsidePage: boolean) {
    const reader = this.archiveReaders.get(session.sessionId);
    if (!reader) return false;
    reader.outsidePage = outsidePage ? session : undefined;
    return outsidePage;
  }

  beginLookup(sessionId: string) {
    const token = Symbol(sessionId);
    this.lookups.set(sessionId, token);
    return () => this.lookups.get(sessionId) === token && this.lookups.delete(sessionId);
  }

  observed(sessionId: string) {
    this.lookups.delete(sessionId);
  }

  find(sessionId: string): SessionSummary | undefined {
    // The tree maintains its reactive @id index across attach/detach and ID edits.
    // Read empty membership too: the first attachment creates the index bucket.
    if (this.sessions.length === 0) return undefined;
    const session = findModelById(this, SessionSummary, sessionId);
    // Identifier lookup is tree-wide; never return a sibling catalog's summary.
    return session?.parent === this ? session : undefined;
  }

  projectSessions(projectPath: string): readonly SessionSummary[] {
    return this.sessions.filter((session) => session.projectPath === projectPath);
  }
}
