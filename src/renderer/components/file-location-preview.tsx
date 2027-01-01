import { observer } from "r-state-tree/react";
import type { SessionPresentationStore } from "../stores/SessionPresentationStore";
import { formatSourceLocation } from "../../utils/source-location";
import { ChatImage } from "./chat-image-blinders";
import { FullscreenMessage } from "./fullscreen-message";
import { FullscreenSurface } from "./fullscreen-surface";
import { LinkedFileView } from "./linked-file-view";

/** Shows a linked file for as long as it is open, never as a persisted artifact or transcript. */
export const FileLocationPreview = observer(function FileLocationPreview({
  store,
}: {
  store: SessionPresentationStore;
}) {
  const preview = store.filePreview;
  if (!preview) return null;
  if (preview.viewer === "media" || preview.viewer === "external")
    return <LinkedFileView key={preview.token} store={store} preview={preview} />;
  const location = preview.location;
  if (preview.viewer === "image")
    return (
      <FullscreenSurface
        key={preview.path}
        eyebrow="Image"
        mode="canvas"
        title={preview.path}
        onClose={() => store.closeFilePreview()}
      >
        <div className="flex h-full w-full items-center justify-center bg-muted/35 p-8">
          <ChatImage
            src={`data:${preview.mimeType};base64,${preview.data}`}
            alt={preview.path}
            draggable={false}
            className="max-h-[calc(100vh-112px)] max-w-full rounded-lg border border-border/65 bg-card object-contain shadow-xl"
          />
        </div>
      </FullscreenSurface>
    );
  const changes = location.view === "changes";
  const range =
    location.range ??
    (location.line === undefined ? undefined : { start: { line: location.line } });
  return (
    <FullscreenMessage
      key={preview.path}
      allowSourceView
      eyebrow={
        changes
          ? `${store.editorAvailable ? "This file is outside the selected project" : "VS Code is not available here"}, so Cake shows its current text without the requested diff`
          : location.symbol
            ? `Could not look up ${location.symbol}`
            : "Read only"
      }
      title={formatSourceLocation({ ...location, path: preview.path })}
      text={preview.content}
      markdown={
        /\.(md|markdown|mdown)$/i.test(preview.path) &&
        !location.view &&
        !location.symbol &&
        !location.range &&
        location.line === undefined &&
        !location.ranges?.length
      }
      sourceRanges={
        changes && location.side === "before" ? [] : (location.ranges ?? (range ? [range] : []))
      }
      onClose={() => store.closeFilePreview()}
    />
  );
});
