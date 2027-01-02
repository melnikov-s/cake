import type { ReactNode } from "react";
import { observer } from "r-state-tree/react";
import type { SessionPresentationStore } from "../stores/SessionPresentationStore";
import { formatSourceLocation } from "../../utils/source-location";
import { ConversationMarkdownProvider } from "./conversation-markdown-provider";
import { FileViewer } from "./file-viewer";
import { FullscreenMessage } from "./fullscreen-message";
import { InlineArtifactContext, type LinkedFileOrigin } from "./inline-artifact-context";
import { LinkedFileView } from "./linked-file-view";

/** Gives the viewer, which is outside the chat, what the chat reads its files with. */
function LinkingMessage({
  origin,
  children,
}: {
  origin: LinkedFileOrigin | undefined;
  children: ReactNode;
}) {
  const behavior = origin?.message.behavior;
  return (
    <InlineArtifactContext value={origin?.message}>
      <ConversationMarkdownProvider
        workspacePath={behavior?.workspacePath}
        projectPath={behavior?.projectPath}
        stateSessionId={behavior?.messageReferenceSessionId}
      >
        {children}
      </ConversationMarkdownProvider>
    </InlineArtifactContext>
  );
}

/** Shows a linked file for as long as it is open, never as a persisted artifact or transcript. */
export const FileLocationPreview = observer(function FileLocationPreview({
  store,
}: {
  store: SessionPresentationStore;
}) {
  const preview = store.filePreview;
  if (!preview) return null;
  const close = () => store.closeFilePreview();
  const origin = store.filePreviewOrigin;
  if (preview.viewer === "media")
    return (
      <LinkingMessage key={preview.token} origin={origin}>
        <FileViewer file={origin?.file} type={preview.mediaType} onClose={close}>
          {(navigation) => (
            <LinkedFileView
              store={store}
              preview={preview}
              navigation={navigation}
              onClose={close}
            />
          )}
        </FileViewer>
      </LinkingMessage>
    );
  if (preview.viewer === "external")
    return <LinkedFileView key={preview.token} store={store} preview={preview} onClose={close} />;
  const location = preview.location;
  if (preview.viewer === "image")
    return (
      <LinkingMessage key={preview.path} origin={origin}>
        <FileViewer
          file={origin?.file}
          type="image"
          image={{
            src: `data:${preview.mimeType};base64,${preview.data}`,
            alt: preview.path,
            eyebrow: "Image",
          }}
          onClose={close}
        />
      </LinkingMessage>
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
      onClose={close}
    />
  );
});
