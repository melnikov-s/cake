import type { StoreSnapshot } from "r-state-tree";
import type { WindowConversationSelection } from "../stores/AppShellStore";

function child(snapshot: StoreSnapshot, name: string) {
  const value = snapshot.children?.[name];
  return value && !Array.isArray(value) ? value : undefined;
}

/** An unfinished renderer preview is not a resumable Pi identity. Persist its source instead. */
export function withoutSessionForkPreviews(
  snapshot: StoreSnapshot,
  sources: ReadonlyMap<string, string>,
  history: readonly string[],
): StoreSnapshot {
  if (!sources.size) return snapshot;
  const registry = child(snapshot, "sessionRegistry");
  const navigation = child(snapshot, "appShellStore");
  const panes = child(snapshot, "sessionLayoutStore");
  if (registry) {
    const targets = registry.state?.targets;
    if (registry.state && Array.isArray(targets))
      registry.state.targets = targets.filter((target) => !sources.has(target.sessionId));
    const sessions = registry.children?.sessions;
    if (registry.children && Array.isArray(sessions))
      registry.children.sessions = sessions.filter(
        (session) => !session || !sources.has(String(session.key)),
      );
  }
  if (navigation?.state && Array.isArray(navigation.state.sessionHistory))
    navigation.state.sessionHistory = navigation.state.sessionHistory.map((entry) => ({
      ...entry,
      sessionId: sources.get(entry.sessionId) ?? entry.sessionId,
    }));
  if (navigation?.state) {
    const { state } = navigation;
    // The source was visited first and keeps its own Recents entry.
    if (Array.isArray(state.recentVisits))
      state.recentVisits = state.recentVisits.filter((visit) => !sources.has(visit.sessionId));
    // SAFETY: captured directly from the local AppShellStore, not loaded window data.
    const interacted = state.lastInteractedConversation as WindowConversationSelection | undefined;
    if (interacted?.kind === "project-session" && sources.has(interacted.sessionId))
      state.lastInteractedConversation = {
        ...interacted,
        sessionId: sources.get(interacted.sessionId),
      };
  }
  const capture = child(snapshot, "screenCaptureStore");
  // SAFETY: captured directly from the local ScreenCaptureAttachmentStore, not loaded window data.
  const lastTarget = capture?.state?.lastTarget as WindowConversationSelection | undefined;
  if (capture?.state && lastTarget?.kind === "project-session" && sources.has(lastTarget.sessionId))
    capture.state.lastTarget = { ...lastTarget, sessionId: sources.get(lastTarget.sessionId) };
  if (panes) panes.state = { ...panes.state, history: history.map((id) => sources.get(id) ?? id) };
  return snapshot;
}
