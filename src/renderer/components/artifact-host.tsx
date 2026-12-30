import { useState, type ReactNode } from "react";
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

import type { ArtifactTalkStore } from "../stores/ArtifactTalkStore";

interface ArtifactHostProps {
  talk?: ArtifactTalkStore;
  record: ArtifactRecord;
  presentation?: "workspace" | "inline" | "fullscreen" | "side-panel" | "page";
  viewingSurface?: "library";
  onClose?(): void;
  wrapContent?(content: ReactNode): ReactNode;
  inlineWidgets?: InlineWidgetStore;
  stateSessionId?: string;
  onOpenInWidgets?(): void;
  /** The chat that shows the artifact, where `stateSessionId` can be its creator. */
  openedFrom?: string | null;
  messageBoard?: MessageBoardStore;
  onOpenSourceLocation?(location: SourceLocation): void;
}

export const ArtifactHost = observer(function ArtifactHost({
  record,
  talk,
  presentation = "workspace",
  viewingSurface,
  onClose,
  wrapContent,
  inlineWidgets,
  stateSessionId,
  openedFrom = stateSessionId,
  onOpenInWidgets,
  messageBoard,
  onOpenSourceLocation,
}: ArtifactHostProps) {
  const artifact = record.artifact;
  const [fullscreen, setFullscreen] = useState(false);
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
      {artifact.kind === "file" ? <FileArtifact artifact={artifact} /> : null}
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
            talk={talk}
            stateSessionId={stateSessionId}
            inlineWidgets={inlineWidgets}
            onInteraction={viewing.onPointerDownCapture}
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

  if (presentation === "side-panel") {
    const canvas = artifact.kind === "widget" || artifact.kind === "html";
    const content =
      artifact.kind === "widget" ? (
        <WidgetArtifact
          artifact={artifact}
          stateSessionId={stateSessionId}
          inlineWidgets={inlineWidgets}
          onInteraction={viewing.onPointerDownCapture}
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
        <ResizableSurface
          label={title}
          fill
          renderExpanded={
            fullscreen
              ? (targetRef) => (
                  <ArtifactPresentationSurface
                    record={record}
                    sessionId={stateSessionId}
                    openedFrom={openedFrom}
                    onClose={closeFullscreen}
                  >
                    <div ref={targetRef} className="h-full min-h-0 w-full" />
                  </ArtifactPresentationSurface>
                )
              : undefined
          }
        >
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

  return (
    <article
      {...viewing}
      className="relative min-w-0"
      data-artifact-id={artifact.id}
      data-artifact-kind={artifact.kind}
    >
      {artifact.kind !== "diagram" && artifact.kind !== "message-board" && (
        <FullscreenButton
          className="absolute top-0 right-0 z-10 bg-background/85"
          label={`View ${title} fullscreen`}
          onClick={() => setFullscreen(true)}
        />
      )}
      {artifact.kind === "widget" ? (
        <ResizableSurface
          label={title}
          subtleGrip={presentation === "inline"}
          renderExpanded={
            fullscreen
              ? (targetRef) => (
                  <ArtifactPresentationSurface
                    record={record}
                    sessionId={stateSessionId}
                    openedFrom={openedFrom}
                    onClose={closeFullscreen}
                  >
                    <div ref={targetRef} className="h-full min-h-0 w-full" />
                  </ArtifactPresentationSurface>
                )
              : undefined
          }
        >
          <WidgetArtifact
            artifact={artifact}
            stateSessionId={stateSessionId}
            inlineWidgets={inlineWidgets}
            onInteraction={viewing.onPointerDownCapture}
            fill
            presentation={fullscreen ? "workspace" : presentation}
          />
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
      {fullscreen && artifact.kind !== "widget" && (
        <ArtifactPresentationSurface
          record={record}
          sessionId={stateSessionId}
          openedFrom={openedFrom}
          onClose={closeFullscreen}
        >
          {renderArtifact(true)}
        </ArtifactPresentationSurface>
      )}
    </article>
  );
});
