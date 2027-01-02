import { useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { useAppDocument } from "../hooks/use-app-document";
import { RootStore } from "../stores/RootStore";
import { AppNotifications } from "./app-notifications";
import { ArtifactHost } from "./artifact-host";
import { isMacPlatform, nativeWindowControlsInset } from "../lib/platform";
import { cn } from "../lib/utils";
import { Callout } from "./ui/callout";
import { LoadingState } from "./ui/loading-state";
import { describedTooltip } from "./ui/tooltip";

/** The whole page of a window that shows one artifact, at the size of the window. */
export const ArtifactPage = observer(function ArtifactPage() {
  const root = useStore(RootStore);
  const { detailStore: detail, sessionId } = root.artifactMenuStore;
  const record = detail.selectedRecord;
  const target = root.props.artifactPage;
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const widget = record?.artifact.kind === "widget";
  useAppDocument(root, record?.artifact.title);
  return (
    <div
      data-slot="artifact-page"
      className="safe-x flex h-full min-h-0 flex-col bg-background text-foreground"
    >
      {(isMacPlatform || widget) && (
        <header
          className={cn(
            "flex min-h-title-bar shrink-0 items-center gap-2 border-b border-border/65 bg-sidebar pr-2 pl-[max(0.75rem,var(--window-controls-width,0px))] select-none [app-region:drag]",
            isMacPlatform && nativeWindowControlsInset,
          )}
        >
          {/* The names give way first: Cake's Stop button must stay in the window. */}
          <span className="min-w-0 shrink-[99] truncate text-xs font-medium text-muted-foreground">
            {record?.artifact.title}
          </span>
          {widget && target?.chatTitle && (
            <span
              {...describedTooltip(`Opened from ${target.chatTitle}`)}
              className="min-w-0 shrink-[9999] truncate text-xs text-muted-foreground/80"
            >
              {target.chatTitle}
            </span>
          )}
          <span className="flex-1" />
          <div ref={setToolbar} className="flex min-w-0 items-center" />
        </header>
      )}
      {detail.error && (
        <div className="p-3">
          <Callout variant="error">{detail.error}</Callout>
        </div>
      )}
      {record ? (
        <div className="min-h-0 flex-1">
          <ArtifactHost
            key={record.artifact.id}
            record={record}
            presentation="page"
            // A widget from the Widgets tab keeps the state access that it had there.
            stateSessionId={
              target?.attachmentId || target?.stateSessionId ? target.stateSessionId : sessionId
            }
            linkedStateOnly={
              target?.stateSessionId !== undefined && target.stateSessionId !== sessionId
            }
            attachmentId={target?.attachmentId}
            openedFrom={sessionId ?? null}
            toolbar={toolbar}
            inlineWidgets={root.inlineWidgetStore}
            messageBoard={detail.messageBoardStore}
          />
        </div>
      ) : (
        !detail.error && (
          <div className="grid flex-1 place-items-center">
            <LoadingState label="Loading artifact" />
          </div>
        )
      )}
      <AppNotifications />
    </div>
  );
});
