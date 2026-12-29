import { observer, useStore } from "r-state-tree/react";
import { useAppDocument } from "../hooks/use-app-document";
import { RootStore } from "../stores/RootStore";
import { AppNotifications } from "./app-notifications";
import { ArtifactHost } from "./artifact-host";
import { Callout } from "./ui/callout";
import { LoadingState } from "./ui/loading-state";

/** The whole page of a window that shows one artifact, at the size of the window. */
export const ArtifactPage = observer(function ArtifactPage() {
  const root = useStore(RootStore);
  const { detailStore: detail, sessionId } = root.artifactMenuStore;
  const record = detail.selectedRecord;
  useAppDocument(root, record?.artifact.title);
  return (
    <div
      data-slot="artifact-page"
      className="safe-x flex h-full min-h-0 flex-col bg-background text-foreground"
    >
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
            stateSessionId={sessionId}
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
