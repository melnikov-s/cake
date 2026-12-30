import { observer, useStore } from "r-state-tree/react";
import { useAppDocument } from "../hooks/use-app-document";
import { RootStore } from "../stores/RootStore";
import { AppNotifications } from "./app-notifications";
import { ArtifactHost } from "./artifact-host";
import { ArtifactInk, ArtifactTalkControls } from "./artifact-talk";
import { isMacPlatform, nativeWindowControlsInset } from "../lib/platform";
import { cn } from "../lib/utils";
import { Callout } from "./ui/callout";
import { LoadingState } from "./ui/loading-state";

/** The whole page of a window that shows one artifact, at the size of the window. */
export const ArtifactPage = observer(function ArtifactPage() {
  const root = useStore(RootStore);
  const { detailStore: detail, sessionId } = root.artifactMenuStore;
  // Keep the scene and its exact source revision mounted while recording or retrying.
  const record = root.artifactTalk?.record ?? detail.selectedRecord;
  const talk =
    record?.artifact.kind === "widget" &&
    record.artifact.payload.source.includes("@excalidraw/excalidraw") &&
    sessionId === root.props.artifactPage?.sessionId
      ? root.artifactTalk
      : undefined;
  const target = root.props.artifactPage;
  const error = talk?.error ?? talk?.recording?.error;
  useAppDocument(root, record?.artifact.title);
  return (
    <div
      data-slot="artifact-page"
      className="safe-x flex h-full min-h-0 flex-col bg-background text-foreground"
    >
      {(isMacPlatform || talk) && (
        <header
          className={cn(
            "flex min-h-title-bar shrink-0 items-center gap-2 border-b border-border/65 bg-sidebar pr-2 pl-[max(0.75rem,var(--window-controls-width,0px))] select-none [app-region:drag]",
            isMacPlatform && nativeWindowControlsInset,
            talk?.record && "max-[525px]:flex-col max-[525px]:items-end max-[525px]:py-1",
          )}
        >
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
            {record?.artifact.title}
          </span>
          {talk && record && <ArtifactTalkControls talk={talk} record={record} />}
        </header>
      )}
      {detail.error && (
        <div className="p-3">
          <Callout variant="error">{detail.error}</Callout>
        </div>
      )}
      {record ? (
        <div className="relative min-h-0 flex-1">
          <div className="h-full" inert={Boolean(talk?.record)}>
            <ArtifactHost
              talk={talk}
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
              inlineWidgets={root.inlineWidgetStore}
              messageBoard={detail.messageBoardStore}
            />
          </div>
          {talk?.record && <ArtifactInk talk={talk} />}
          {error && (
            <div className="absolute inset-x-3 top-16 mx-auto w-fit max-w-full">
              <Callout variant="error">{error}</Callout>
            </div>
          )}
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
