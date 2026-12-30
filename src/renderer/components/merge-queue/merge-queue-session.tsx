import type { ReactNode } from "react";
import { observer, useStore } from "r-state-tree/react";
import { cn } from "../../lib/utils";
import { RootStore } from "../../stores/RootStore";
import { SessionActivityIndicator, sessionActivityLabel } from "../session-activity-indicator";
import { FastTrackIndicator } from "../ui/fast-track-indicator";
import { MetaList } from "../ui/meta-list";
import { NavItem } from "../ui/nav-item";

/** A session in one of the queue's lists. It opens the session's own conversation. */
export const MergeQueueSession = observer(function MergeQueueSession({
  sessionId,
  title,
  label,
  leading,
  facts = [],
  note,
  live = false,
  fastTrack = false,
  actions,
}: {
  sessionId: string;
  /** What a finished batch called it, once Cake does not list the session any more. */
  title?: string;
  /** When the generated session name repeats the status above it. */
  label?: string;
  leading?: ReactNode;
  facts?: readonly ReactNode[];
  /** What the user or an agent wrote about it. */
  note?: ReactNode;
  /** Also what the session does now. */
  live?: boolean;
  /** It merged on the fast track. Otherwise the session's present choice counts. */
  fastTrack?: boolean;
  actions?: ReactNode;
}) {
  const root = useStore(RootStore);
  const name = root.sessionMetadataStore.sessionTitle(sessionId) ?? title ?? "Session";
  const wait = root.sidebarStore.sessionListStore.sessionWait(sessionId);
  const activity = live
    ? wait?.for === "user"
      ? wait.activity
      : root.sessionMetadataStore.sessionActivity(sessionId)
    : undefined;
  const status = live && ((activity && sessionActivityLabel(activity)) ?? "Not running");
  return (
    <li
      className={cn(
        "flex min-w-0 gap-2 border-b border-hairline-subtle py-1 last:border-b-0",
        leading ? "items-start" : "items-center",
      )}
    >
      {leading}
      <div className="min-w-0 flex-1">
        <NavItem
          wholeRowAction
          className="-mx-2 w-[calc(100%+1rem)] text-sm text-foreground"
          actionProps={{ "aria-label": label ? `${label}: ${name}` : name }}
          label={
            <span className="wrap-anywhere" title={name}>
              {label ?? name}
              {(fastTrack || root.sessionMetadataStore.onFastTrack(sessionId)) && (
                <FastTrackIndicator className="ml-1.5" />
              )}
            </span>
          }
          description={
            (facts.some(Boolean) || status) && (
              <span className="flex min-w-0 items-center gap-1.5 wrap-anywhere text-foreground/80">
                <MetaList items={[...facts, status]} />
                <SessionActivityIndicator activity={activity} />
              </span>
            )
          }
          onClick={() =>
            void root.conversationNavigatorStore.open({
              target: { kind: "project-session", sessionId },
            })
          }
        />
        {note && (
          <p className="pb-1 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground/80">
            {note}
          </p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </li>
  );
});
