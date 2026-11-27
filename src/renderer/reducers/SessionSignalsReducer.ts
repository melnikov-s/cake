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
      signals.sessions = [
        ...signals.sessions.filter(({ sessionId }) => !affected?.has(sessionId)),
        ...entries.flatMap((entry) => (entry.session ? [entry.session] : [])),
      ];
      signals.resolvedSessionIds = [
        ...signals.resolvedSessionIds.filter((sessionId) => !affected?.has(sessionId)),
        ...entries.filter(({ resolved }) => resolved).map(({ sessionId }) => sessionId),
      ];
      if (update._tag === "Reconciled" || update._tag === "Removed") {
        const purposes = { ...signals.purposes };
        for (const id of affected) delete purposes[id];
        if (update._tag === "Reconciled")
          for (const { sessionId, purpose } of update.entries)
            if (purpose) purposes[sessionId] = purpose;
        signals.purposes = purposes;
      }
    }
    for (let index = model.sessions.length - 1; index >= 0; index--) {
      const session = model.sessions[index]!;
      if (affected && !affected.has(session.sessionId)) continue;
      const signal = signals.find(session.sessionId);
      session.purpose = signals.purposes[session.sessionId] ?? signal?.purpose ?? session.purpose;
      if (signal) {
        session.resolved = false;
        session.running = signal.running;
        session.workingStartedAt = signal.workingStartedAt;
        session.unread = signal.unread;
        session.recoveryIssue = signal.recoveryIssue;
        session.latestTurnOutcome = signal.latestTurnOutcome;
      } else if (signals.isResolved(session.sessionId)) {
        session.resolved = true;
        session.running = false;
      } else if (update._tag === "Removed" || !session.resolved) model.sessions.splice(index, 1);
    }
  });
}
