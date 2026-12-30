import { batch } from "r-state-tree";
import type { ProjectSessionSignalsUpdate } from "../../contracts/project-sessions/project-session-signals";
import type { SessionCatalog } from "../models/SessionCatalog";

/** Background attention can update cached rows, but never materializes list details. */
export function applySessionSignalsUpdate(
  model: SessionCatalog,
  update: ProjectSessionSignalsUpdate,
) {
  batch(() => {
    const signals = model.signals;
    if (update._tag === "TitleChanged") {
      model.observed(update.sessionId);
      const existing = model.find(update.sessionId);
      if (existing) existing.title = update.title;
      return;
    }
    let affected: Set<string> | undefined;
    if (update._tag === "Snapshot") {
      signals.loaded = true;
      signals.sessions = update.sessions;
      signals.purposes = update.purposes ?? {};
      signals.resolvedSessionIds = update.resolvedSessionIds ?? [];
    } else {
      const entries =
        update._tag === "Reconciled"
          ? update.entries
          : update._tag === "Upserted"
            ? [{ sessionId: update.session.sessionId, session: update.session, resolved: false }]
            : [{ sessionId: update.sessionId, resolved: update._tag === "Resolved" }];
      affected = new Set(entries.map(({ sessionId }) => sessionId));
      for (const entry of entries)
        if (!entry.session && !entry.resolved) model.observed(entry.sessionId);
      signals.sessions = [
        ...signals.sessions.filter(({ sessionId }) => !affected?.has(sessionId)),
        ...entries.flatMap((entry) => (entry.session ? [entry.session] : [])),
      ];
      signals.resolvedSessionIds = [
        ...signals.resolvedSessionIds.filter((sessionId) => !affected?.has(sessionId)),
        ...entries.filter(({ resolved }) => resolved).map(({ sessionId }) => sessionId),
      ];
      // Deleting a session keeps its recorded purpose, as the next Snapshot does:
      // links in history still say who the removed session worked for.
      if (update._tag === "Reconciled") {
        const purposes = { ...signals.purposes };
        for (const { sessionId, purpose } of update.entries)
          if (purpose) purposes[sessionId] = purpose;
          else delete purposes[sessionId];
        signals.purposes = purposes;
      }
    }
    for (let index = model.sessions.length - 1; index >= 0; index--) {
      const session = model.sessions[index]!;
      if (affected && !affected.has(session.sessionId)) continue;
      model.observed(session.sessionId);
      const signal = signals.find(session.sessionId);
      session.purpose = signals.purposes[session.sessionId] ?? signal?.purpose ?? session.purpose;
      if (signal) {
        session.resolved = false;
        session.running = signal.running;
        session.waitingForBackground = signal.waitingForBackground;
        session.backgroundJobs = signal.backgroundJobs;
        session.workingStartedAt = signal.workingStartedAt;
        session.unread = signal.unread;
        session.recoveryIssue = signal.recoveryIssue;
        session.latestTurnOutcome = signal.latestTurnOutcome;
      } else if (signals.isResolved(session.sessionId)) {
        session.resolved = true;
        session.running = false;
        session.waitingForBackground = undefined;
        session.backgroundJobs = undefined;
      } else if (update._tag === "Removed" || !session.resolved) model.sessions.splice(index, 1);
    }
  });
}
