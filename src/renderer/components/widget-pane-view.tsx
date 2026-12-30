import { useState, type ComponentProps, type Ref } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { ArtifactWindowState } from "../../contracts/artifacts/artifact-window";
import { RootStore } from "../stores/RootStore";
import { ArtifactPresentationSurface } from "./artifact-presentation-surface";
import { OpenArtifactWindowButton } from "./open-artifact-window-button";
import { FullscreenButton } from "./ui/fullscreen-button";
import { ResizableSurface } from "./ui/resizable-surface";
import { WidgetArtifact } from "./widget-artifact";

export interface WidgetPaneSource extends Pick<
  ComponentProps<typeof WidgetArtifact>,
  "artifact" | "stateSessionId" | "attachmentId" | "viewSession"
> {
  /** Whether the open conversation has its own link to this widget. */
  linked: boolean;
}

/** Through its own link a conversation reads the state itself, also after the widget is unpinned. */
const windowState = ({
  linked,
  stateSessionId,
  attachmentId,
}: WidgetPaneSource): ArtifactWindowState | undefined =>
  linked
    ? undefined
    : { ...(stateSessionId && { stateSessionId }), ...(attachmentId && { attachmentId }) };

export const WidgetPaneActions = observer(function WidgetPaneActions({
  source,
  onFullscreen,
}: {
  source: WidgetPaneSource;
  onFullscreen(): void;
}) {
  const { artifact } = source;
  const session = useStore(RootStore).widgetDirectoryStore.context?.session;
  return (
    <>
      <FullscreenButton
        label={`View ${artifact.title ?? artifact.id} fullscreen`}
        onClick={onFullscreen}
      />
      <OpenArtifactWindowButton
        artifact={artifact}
        sessionId={session?.sessionId}
        state={windowState(source)}
      />
    </>
  );
});

/** The widget selected in the Widgets tab. Fullscreen moves this live view and later returns it. */
export const WidgetPaneView = observer(function WidgetPaneView({
  source,
  fullscreen,
  onFullscreen,
  onExitFullscreen,
}: {
  source: WidgetPaneSource;
  fullscreen: boolean;
  onFullscreen(): void;
  onExitFullscreen(): void;
}) {
  const root = useStore(RootStore);
  const [fullscreenToolbar, setFullscreenToolbar] = useState<HTMLElement | null>(null);
  const { linked, ...view } = source;
  const { artifact, attachmentId } = view;
  const sessionId = root.widgetDirectoryStore.context?.session?.sessionId;
  return (
    <ResizableSurface
      label={artifact.title ?? artifact.id}
      fill
      renderExpanded={
        fullscreen
          ? (targetRef: Ref<HTMLDivElement>) => (
              <ArtifactPresentationSurface
                record={{ artifact }}
                // A chat can only discuss an artifact that is linked to it.
                sessionId={linked ? sessionId : undefined}
                openedFrom={sessionId}
                windowState={windowState(source)}
                fromWidgetsTab
                toolbarRef={setFullscreenToolbar}
                onClose={onExitFullscreen}
              >
                <div ref={targetRef} className="h-full min-h-0 w-full" />
              </ArtifactPresentationSurface>
            )
          : undefined
      }
    >
      <WidgetArtifact
        {...view}
        inlineWidgets={root.inlineWidgetStore}
        linkedStateOnly={!attachmentId && !linked}
        surface={fullscreen ? "fullscreen" : "widgets"}
        onFullscreen={fullscreen ? undefined : onFullscreen}
        chatSessionId={sessionId ?? null}
        toolbar={fullscreen ? fullscreenToolbar : undefined}
        fill
      />
    </ResizableSurface>
  );
});
