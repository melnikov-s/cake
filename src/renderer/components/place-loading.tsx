import { useEffect, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { LoadingState } from "@/components/ui/loading-state";
import { RootStore } from "../stores/RootStore";

/** A quicker load shows nothing, so a fast connection does not flicker. */
const SHOW_AFTER_MS = 300;

/** What the open conversation waits for, or nothing when it shows its messages, an error or that
 * it is empty. */
function loadingLabel(root: RootStore) {
  const active = root.appShellStore.activeConversation;
  if (!active || active.kind === "automation-session") return undefined;
  const { sessionId } = active;
  // The merge queue takes the place of the chat and waits for none of its messages.
  if (root.mergeQueueStore.shownProject !== undefined) return undefined;
  if (active.kind === "cake-chat") {
    const session = root.cakeChatCollectionStore.registry.find(sessionId);
    if (session?.conversationSessionStore.chatStore.transcriptInteraction.placingMessages)
      return "placing";
    return session &&
      !session.model.transcriptCurrent &&
      !session.model.parts.length &&
      !session.model.observationError &&
      !root.cakeChatCollectionStore.pendingSessions.isPending(sessionId)
      ? "Loading messages"
      : undefined;
  }
  const workbench = root.projectWorkbenchStore;
  if (workbench.openingSession && workbench.openingSession.sessionId !== sessionId)
    return "Opening session";
  if (workbench.contextError(sessionId)) return undefined;
  const session = root.sessionRegistry.findSession(sessionId);
  if (!session) return "Opening session";
  if (session.conversationSessionStore.chatStore.transcriptInteraction.placingMessages)
    return "placing";
  return session.hydrated ||
    session.model.parts.length ||
    session.model.observationError ||
    workbench.integrationUnavailable(sessionId)
    ? undefined
    : "Opening session";
}

/**
 * Says that the browser's open conversation is still loading. It continues the first paint in
 * browser/index.html at the same place, and stays there while what it waits for changes.
 */
export const PlaceLoading = observer(function PlaceLoading() {
  const root = useStore(RootStore);
  const loading = root.props.browserHost ? loadingLabel(root) : undefined;
  // Keep the same indicator (and its elapsed delay) through the commit where
  // the snapshot arrives and the transcript registers its placement in layout.
  const pending = loading === "placing" ? undefined : loading;
  const [previous, setPrevious] = useState(pending);
  useEffect(() => {
    if (!root.props.browserHost) return;
    // Placement may have begun since render, in this commit's layout effects.
    if (loading !== "placing" && (loading || loadingLabel(root) !== "placing"))
      setPrevious(loading);
  }, [root, loading]);
  const waiting = pending ?? previous;
  const connection = root.props.connection;
  if (!root.props.browserHost || !waiting) return null;
  const label =
    !connection || connection.connected
      ? waiting
      : connection.everConnected
        ? "Reconnecting"
        : "Connecting";
  return <Indicator label={label} settling={!pending} />;
});

/** The page itself is what the first indicator waits for. */
let pageLoads = true;

function Indicator({ label, settling }: { label: string; settling: boolean }) {
  const [waited] = useState(() => {
    const sincePageStart = pageLoads ? performance.now() : 0;
    pageLoads = false;
    return sincePageStart;
  });
  const [startedAt] = useState(() => Date.now() - waited);
  const [shown, setShown] = useState(waited >= SHOW_AFTER_MS);
  return (
    <div
      data-slot="place-loading"
      className="pointer-events-none absolute inset-0 z-10 grid animate-[fade-in_120ms_ease-out_both] place-items-center"
      onAnimationStart={(event) => {
        if (event.target === event.currentTarget && !settling) setShown(true);
      }}
      style={{
        animationDelay: `${SHOW_AFTER_MS - waited}ms`,
        // WebKit can advance the fade while the list mounts, before the next paint.
        // Placement can extend an already visible indicator, never start one.
        visibility: settling && !shown ? "hidden" : undefined,
      }}
    >
      <LoadingState label={label} startedAt={startedAt} />
    </div>
  );
}
