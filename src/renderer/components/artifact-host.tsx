import { useState, type ReactNode, type Ref } from "react";
import { Markdown, fencedCode } from "@/components/ai-elements/markdown";
import { ArtifactPresentationSurface } from "./artifact-presentation-surface";
import { ArtifactAttachmentMenu } from "./artifact-attachment-menu";
import { OpenArtifactWindowButton } from "./open-artifact-window-button";
import { SidePanel } from "./ui/side-panel";
import { FullscreenButton } from "@/components/ui/fullscreen-button";
import { ResizableSurface } from "@/components/ui/resizable-surface";
import { observer } from "r-state-tree/react";
import type { ArtifactRecord } from "../../contracts/artifacts/artifact-contract";
import type { SourceLocation } from "../../contracts/editor/source-location";
import { widgetBuilderLabel } from "../../contracts/widgets/widget-builder";
import type { InlineWidgetStore } from "../stores/InlineWidgetStore";
import { WidgetArtifact } from "./widget-artifact";
import { Button } from "./ui/button";
import { WidgetIcon } from "./ui/icons";
import { WidgetInitialPreview } from "./widget-initial-preview";
import { FileArtifact } from "./file-artifact";
import { FileViewer } from "./file-viewer";
import type { FullscreenNavigation } from "./fullscreen-surface";
import { artifactFileType } from "../lib/conversation-files";
import { HtmlArtifact } from "./html-artifact";
import { MediaArtifact } from "./media-artifact";
import { TableArtifact } from "./table-artifact";
import { MessageBoardArtifact } from "./message-board-artifact";
import type { MessageBoardStore } from "../stores/MessageBoardStore";
import { useArtifactViewing } from "../hooks/use-artifact-viewing";
import {
  decodeArtifactLineageId,
  decodeArtifactRevisionNumber,
} from "../../contracts/artifacts/artifact-lineage";

interface ArtifactHostProps {
  record: ArtifactRecord;
  presentation?: "workspace" | "inline" | "fullscreen" | "side-panel" | "page";
  viewingSurface?: "library";
  /** The library puts its fullscreen control in the revision header. */
  fullscreen?: boolean;
  onFullscreen?(): void;
  onClose?(): void;
  /** Which of its message's files it is, if the chat shows it. */
  file?: string;
  /** The way to other files, with `presentation="fullscreen"`. */
  navigation?: FullscreenNavigation;
  wrapContent?(content: ReactNode): ReactNode;
  inlineWidgets?: InlineWidgetStore;
  stateSessionId?: string;
  /** For a window that was opened from the Widgets tab. */
  linkedStateOnly?: boolean;
  attachmentId?: string;
  onOpenInWidgets?(): void;
  /** The chat that shows the artifact, where `stateSessionId` can be its creator. */
  openedFrom?: string | null;
  /** Where a page or the library shows the widget's own buttons. Null until it is there. */
  toolbar?: HTMLElement | null;
  messageBoard?: MessageBoardStore;
  onOpenSourceLocation?(location: SourceLocation): void;
}

export const ArtifactHost = observer(function ArtifactHost({
  record,
  presentation = "workspace",
  viewingSurface,
  fullscreen: controlledFullscreen,
  onFullscreen: onControlledFullscreen,
  onClose,
  file,
  navigation,
  wrapContent,
  inlineWidgets,
  stateSessionId,
  linkedStateOnly,
  attachmentId,
  openedFrom = stateSessionId,
  toolbar,
  onOpenInWidgets,
  messageBoard,
  onOpenSourceLocation,
}: ArtifactHostProps) {
  const artifact = record.artifact;
  const [localFullscreen, setFullscreen] = useState(false);
  const fullscreen = controlledFullscreen ?? localFullscreen;
  const onFullscreen =
    controlledFullscreen === undefined ? () => setFullscreen(true) : onControlledFullscreen;
  const [fullscreenToolbar, setFullscreenToolbar] = useState<HTMLElement | null>(null);
  const viewing = useArtifactViewing({
    lineageId: decodeArtifactLineageId(artifact.id),
    revision: decodeArtifactRevisionNumber(artifact.revision),
    surface:
      viewingSurface ??
      (presentation === "page"
        ? "window"
        : presentation === "workspace" || presentation === "side-panel"
          ? "pane"
          : presentation),
  });
  const closeFullscreen = () => {
    setFullscreen(false);
    if (presentation !== "side-panel") onClose?.();
  };
  const title = artifact.title ?? artifact.id;
  const builder =
    artifact.kind === "widget" || artifact.kind === "html" ? artifact.payload.builder : undefined;

  const renderArtifact = (fill = false) => (
    <>
      {artifact.kind === "message-board" ? (
        messageBoard ? (
          <MessageBoardArtifact store={messageBoard} />
        ) : (
          <Markdown>{artifact.fallback.markdown}</Markdown>
        )
      ) : null}
      {artifact.kind === "markdown" ? (
        <Markdown onOpenSourceLocation={onOpenSourceLocation}>{artifact.payload.markdown}</Markdown>
      ) : null}
      {artifact.kind === "table" ? <TableArtifact artifact={artifact} /> : null}
      {artifact.kind === "diagram" ? (
        <Markdown onOpenSourceLocation={onOpenSourceLocation}>
          {fencedCode(artifact.payload.source, "mermaid")}
        </Markdown>
      ) : null}
      {artifact.kind === "media" ? <MediaArtifact artifact={artifact} /> : null}
      {artifact.kind === "diff" ? (
        <pre className="overflow-x-auto font-mono text-xs leading-relaxed">
          {artifact.payload.diff}
        </pre>
      ) : null}
      {artifact.kind === "html" ? (
        <HtmlArtifact artifact={artifact} fill={fill} frameless={presentation === "page"} />
      ) : null}
      {artifact.kind === "file" ? <FileArtifact artifact={artifact} fill={fill} /> : null}
    </>
  );

  if (presentation === "page") {
    const canvas = artifact.kind === "widget" || artifact.kind === "html";
    return (
      <article
        {...viewing}
        className={
          canvas
            ? "h-full min-h-0 overflow-hidden pb-(--safe-bottom)"
            : "h-full min-h-0 overflow-auto px-8 py-8 pb-safe-8 max-[620px]:px-4"
        }
        data-artifact-id={artifact.id}
        data-artifact-kind={artifact.kind}
      >
        {artifact.kind === "widget" ? (
          <WidgetArtifact
            artifact={artifact}
            stateSessionId={stateSessionId}
            linkedStateOnly={linkedStateOnly}
            attachmentId={attachmentId}
            inlineWidgets={inlineWidgets}
            onInteraction={viewing.onPointerDownCapture}
            surface="window"
            chatSessionId={openedFrom}
            toolbar={toolbar}
            fill
          />
        ) : canvas ? (
          renderArtifact(true)
        ) : (
          <div className="mx-auto w-full max-w-3xl">{renderArtifact(true)}</div>
        )}
      </article>
    );
  }

  const renderExpanded = fullscreen
    ? (targetRef: Ref<HTMLDivElement>) => (
        <ArtifactPresentationSurface
          record={record}
          sessionId={stateSessionId}
          openedFrom={openedFrom}
          toolbarRef={setFullscreenToolbar}
          onClose={closeFullscreen}
        >
          <div ref={targetRef} className="h-full min-h-0 w-full" />
        </ArtifactPresentationSurface>
      )
    : undefined;

  if (presentation === "side-panel") {
    const canvas = artifact.kind === "widget" || artifact.kind === "html";
    const content =
      artifact.kind === "widget" ? (
        <WidgetArtifact
          artifact={artifact}
          stateSessionId={stateSessionId}
          inlineWidgets={inlineWidgets}
          onInteraction={viewing.onPointerDownCapture}
          surface={fullscreen ? "fullscreen" : "artifacts"}
          onFullscreen={fullscreen ? undefined : onFullscreen}
          chatSessionId={openedFrom}
          toolbar={fullscreen ? fullscreenToolbar : undefined}
          fill
        />
      ) : (
        renderArtifact(true)
      );
    return (
      <SidePanel
        title={title}
        onClose={() => onClose?.()}
        headerActions={
          <>
            <ArtifactAttachmentMenu
              artifact={artifact}
              sessionId={stateSessionId ?? artifact.sessionId}
            />
            <OpenArtifactWindowButton artifact={artifact} sessionId={openedFrom ?? undefined} />
            <FullscreenButton
              label={`View ${title} fullscreen`}
              onClick={() => setFullscreen(true)}
            />
          </>
        }
      >
        <ResizableSurface label={title} fill renderExpanded={renderExpanded}>
          <article
            {...viewing}
            className={
              canvas
                ? "h-full min-h-0 overflow-hidden pb-(--safe-bottom)"
                : "h-full min-h-0 overflow-auto p-4 pb-safe-4"
            }
            data-artifact-id={artifact.id}
            data-artifact-kind={artifact.kind}
          >
            {wrapContent ? wrapContent(content) : content}
          </article>
        </ResizableSurface>
      </SidePanel>
    );
  }

  if (presentation === "fullscreen") {
    const content =
      artifact.kind === "widget" ? (
        <WidgetArtifact
          artifact={artifact}
          stateSessionId={stateSessionId}
          inlineWidgets={inlineWidgets}
          onInteraction={viewing.onPointerDownCapture}
          surface="fullscreen"
          chatSessionId={openedFrom}
          toolbar={fullscreenToolbar}
          fill
          presentation="workspace"
        />
      ) : (
        renderArtifact(true)
      );
    return (
      <ArtifactPresentationSurface
        record={record}
        sessionId={stateSessionId}
        openedFrom={openedFrom}
        toolbarRef={setFullscreenToolbar}
        navigation={navigation}
        onClose={closeFullscreen}
      >
        <article
          {...viewing}
          className="h-full min-h-0 w-full"
          data-artifact-id={artifact.id}
          data-artifact-kind={artifact.kind}
        >
          {wrapContent ? wrapContent(content) : content}
        </article>
      </ArtifactPresentationSurface>
    );
  }

  // Keep live frames, table filters and media playback in the same mounted view.
  // Workboard state lives in its store; each board binds to its own scroll container.
  const moveContent =
    artifact.kind === "widget" ||
    (viewingSurface === "library" && artifact.kind !== "message-board");
  return (
    <article
      {...viewing}
      className="relative min-w-0"
      data-artifact-id={artifact.id}
      data-artifact-kind={artifact.kind}
    >
      {viewingSurface !== "library" &&
        artifact.kind !== "diagram" &&
        artifact.kind !== "message-board" && (
          <FullscreenButton
            className="absolute top-0 right-0 z-10 bg-background/85"
            label={`View ${title} fullscreen`}
            onClick={() => setFullscreen(true)}
          />
        )}
      {moveContent ? (
        <ResizableSurface
          label={title}
          fill={artifact.kind !== "widget"}
          subtleGrip={presentation === "inline"}
          renderExpanded={renderExpanded}
        >
          {artifact.kind === "widget" ? (
            <WidgetArtifact
              artifact={artifact}
              stateSessionId={stateSessionId}
              inlineWidgets={inlineWidgets}
              onInteraction={viewing.onPointerDownCapture}
              surface={fullscreen ? "fullscreen" : presentation === "inline" ? "chat" : "artifacts"}
              onFullscreen={fullscreen ? undefined : onFullscreen}
              chatSessionId={openedFrom}
              toolbar={fullscreen ? fullscreenToolbar : toolbar}
              fill
              presentation={fullscreen ? "workspace" : presentation}
            />
          ) : (
            <div className={fullscreen ? "h-full min-h-0 overflow-auto" : undefined}>
              {renderArtifact(fullscreen)}
            </div>
          )}
        </ResizableSurface>
      ) : (
        renderArtifact()
      )}
      {artifact.kind === "widget" &&
        presentation === "inline" &&
        stateSessionId &&
        inlineWidgets?.props.openInWidgets && (
          <Button
            variant="ghost"
            size="sm"
            className="mt-1 gap-1.5"
            onClick={() => {
              inlineWidgets.props.openInWidgets?.(artifact, stateSessionId, record.updatedAt);
              onOpenInWidgets?.();
            }}
          >
            <WidgetIcon />
            Open in Widgets
          </Button>
        )}
      {artifact.kind === "widget" && (
        <WidgetInitialPreview artifact={artifact} inline={presentation === "inline"} />
      )}
      {builder && (
        <p className="mt-2 text-xs text-muted-foreground">
          Built with {widgetBuilderLabel(builder)}
        </p>
      )}
      {fullscreen && !moveContent && (
        <FileViewer file={file} type={artifactFileType(artifact)} onClose={closeFullscreen}>
          {(others) => (
            <ArtifactPresentationSurface
              record={record}
              sessionId={stateSessionId}
              openedFrom={openedFrom}
              navigation={others}
              onClose={closeFullscreen}
            >
              {renderArtifact(true)}
            </ArtifactPresentationSurface>
          )}
        </FileViewer>
      )}
    </article>
  );
});
