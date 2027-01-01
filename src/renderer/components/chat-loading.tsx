import { useEffect, useLayoutEffect, useState } from "react";
import { observer, useOptionalStore } from "r-state-tree/react";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/loading-state";
import { RootStore } from "../stores/RootStore";

/** A quicker load shows nothing, so a fast connection does not flicker. */
const SHOW_AFTER_MS = 300;
/** By then the person may want to do something about it. */
const RETRY_AFTER_MS = 10_000;

/** The page itself is what the first indicator waits for. */
let pageLoads = true;
/** One wait can move from the place of a chat to the chat itself. Its time goes on there. */
let shownNow: { readonly since: number }[] = [];

/**
 * All that a chat pane shows until its messages arrive, centered in the nearest positioned
 * ancestor. In a browser it continues the first paint in browser/index.html at the same place.
 */
export const ChatLoading = observer(function ChatLoading({
  settling = false,
  onRetry,
}: {
  /** The messages are there but not placed yet. An indicator that shows stays; none appears. */
  settling?: boolean;
  onRetry?(): void;
}) {
  const connection = useOptionalStore(RootStore)?.props.connection;
  const [waited] = useState(() => {
    const ongoing = shownNow.at(-1);
    if (ongoing) return performance.now() - ongoing.since;
    return pageLoads ? performance.now() : 0;
  });
  const [startedAt] = useState(() => Date.now() - waited);
  const [shown, setShown] = useState(waited >= SHOW_AFTER_MS);
  const [slow, setSlow] = useState(false);
  useLayoutEffect(() => {
    pageLoads = false;
    const own = { since: performance.now() - waited };
    shownNow.push(own);
    return () => {
      shownNow = shownNow.filter((item) => item !== own);
    };
  }, [waited]);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), RETRY_AFTER_MS - waited);
    return () => clearTimeout(timer);
  }, [waited]);
  const connected = !connection || connection.connected;
  const retry = connected ? onRetry : connection.reconnect;
  return (
    <div
      data-slot="chat-loading"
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
      <div className="relative">
        <LoadingState
          label={
            connected
              ? "Loading messages"
              : connection.everConnected
                ? "Reconnecting"
                : "Connecting"
          }
          startedAt={startedAt}
        />
        {/* Out of the flow, so the text above it stays where it is. */}
        {slow && !settling && retry && (
          <Button
            size="sm"
            variant="outline"
            className="pointer-events-auto absolute left-1/2 top-full mt-3 -translate-x-1/2"
            onClick={retry}
          >
            Try again
          </Button>
        )}
      </div>
    </div>
  );
});
