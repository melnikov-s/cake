import { useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { ProjectWidget } from "../../contracts/artifacts/artifact-lineage";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { LoadingState } from "./ui/loading-state";
import { WidgetPaneActions, WidgetPaneView, type WidgetPaneSource } from "./widget-pane-view";
import { WidgetPaneTitle } from "./widget-pane-title";

/** A widget opened from the Widgets directory without pinning it. */
export const LinkedWidgetPane = observer(function LinkedWidgetPane({
  widget,
}: {
  widget: ProjectWidget;
}) {
  const directory = useStore(RootStore).widgetDirectoryStore;
  const [fullscreen, setFullscreen] = useState(false);
  const artifact = directory.snapshot(widget);
  const source: WidgetPaneSource | undefined = artifact && {
    artifact,
    stateSessionId: widget.sessionId,
    linked: widget.sessionId === directory.context?.session?.sessionId,
  };
  return (
    <>
      <header className="flex items-center border-b border-hairline-subtle px-2 py-1">
        <WidgetPaneTitle
          title={widget.title}
          lineageId={widget.lineageId}
          actions={
            source && <WidgetPaneActions source={source} onFullscreen={() => setFullscreen(true)} />
          }
        />
      </header>
      <div className="mb-(--safe-bottom) min-h-0 min-w-0 flex-1">
        {source ? (
          <WidgetPaneView
            source={source}
            fullscreen={fullscreen}
            onFullscreen={() => setFullscreen(true)}
            onExitFullscreen={() => setFullscreen(false)}
          />
        ) : directory.openError ? (
          <Callout variant="error">
            {directory.openError}
            <Button variant="ghost" size="sm" onClick={() => directory.reload()}>
              Retry
            </Button>
          </Callout>
        ) : (
          <LoadingState label={`Loading ${widget.title}`} />
        )}
      </div>
    </>
  );
});
