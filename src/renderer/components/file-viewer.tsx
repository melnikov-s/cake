import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { observer, useStore } from "r-state-tree/react";
import type { ConversationFileType } from "../../contracts/conversations/conversation-data";
import { useLoadedImage } from "@/lib/use-loaded-image";
import { fileKey, type ConversationFile } from "../lib/conversation-files";
import type { FileViewerStore } from "../stores/FileViewerStore";
import { RootStore } from "../stores/RootStore";
import type { PreparedFile } from "../stores/SessionPresentationStore";
import { useMarkdownLinkActions } from "./ai-elements/markdown";
import { ArtifactHost } from "./artifact-host";
import type { CanonicalTranscriptBehavior } from "./chat-message";
import { FullscreenImage, type FullscreenImageSource } from "./fullscreen-image";
import { FullscreenSurface, type FullscreenNavigation } from "./fullscreen-surface";
import { InlineArtifactContext } from "./inline-artifact-context";
import { LinkedFileView } from "./linked-file-view";
import { LoadingState } from "./ui/loading-state";

const nouns = {
  image: "image",
  pdf: "PDF",
  document: "document",
  audio: "audio file",
  video: "video",
} satisfies Record<ConversationFileType, string>;

interface ShownFileProps {
  file: ConversationFile;
  behavior: CanonicalTranscriptBehavior;
  navigation: FullscreenNavigation;
  onClose(): void;
}

/** The opened image, or the one that the user went to. Both share one surface. */
const ShownImage = observer(function ShownImage({
  opened,
  file,
  behavior,
  navigation,
  onClose,
}: {
  opened: FullscreenImageSource | undefined;
  file: ConversationFile | undefined;
  behavior: CanonicalTranscriptBehavior | undefined;
  navigation: FullscreenNavigation | undefined;
  onClose(): void;
}) {
  const source = file?.source;
  const links = useMarkdownLinkActions();
  const path =
    source?.kind === "path" || source?.kind === "attachment-link" ? source.path : undefined;
  const loaded = useLoadedImage(
    path,
    source?.kind === "attachment-link" ? links?.loadAttachmentImage : links?.loadWorkspaceImage,
  );
  const images = behavior?.store.attachmentImages;
  const stored = source?.kind === "stored" ? source : undefined;
  const { id, sessionId } = stored ?? {};
  useEffect(() => {
    if (id) return images?.retain(id, sessionId);
  }, [id, images, sessionId]);
  const image = id ? images?.image(id) : undefined;
  if (!file)
    return opened && <FullscreenImage {...opened} navigation={navigation} onClose={onClose} />;
  const src =
    source?.kind === "address"
      ? source.src
      : (loaded?.src ?? (image?.status === "ready" ? image.src : undefined));
  const problem =
    loaded?.error ??
    (image?.status === "unavailable"
      ? image.error
      : id && !images
        ? "Images cannot be read here"
        : undefined);
  return (
    <FullscreenImage
      src={src}
      problem={problem}
      alt={file.name}
      caption={file.caption}
      navigation={navigation}
      onClose={onClose}
    />
  );
});

/** Sound or video that a message links to. */
const ShownMedia = observer(function ShownMedia({
  file: { name, source },
  behavior,
  navigation,
  onClose,
}: ShownFileProps) {
  const store = useStore(RootStore).projectWorkbenchStore.presentationStore;
  const [prepared, setPrepared] = useState<{ file?: PreparedFile; error?: string }>();
  const path = source.kind === "path" ? source.path : name;
  const { workspacePath, messageReferenceSessionId: sessionId } = behavior;
  useEffect(() => {
    setPrepared(undefined);
    const request = new AbortController();
    store.readLinkedFile(path, { workspacePath, sessionId }, request.signal).then(
      (file) => !request.signal.aborted && setPrepared({ file }),
      (error: unknown) =>
        !request.signal.aborted &&
        setPrepared({ error: error instanceof Error ? error.message : String(error) }),
    );
    return () => request.abort();
  }, [path, sessionId, store, workspacePath]);
  const file = prepared?.file;
  if (file && (file.viewer === "media" || file.viewer === "external"))
    return (
      <LinkedFileView store={store} preview={file} navigation={navigation} onClose={onClose} />
    );
  return (
    <FullscreenSurface mode="canvas" title={name} navigation={navigation} onClose={onClose}>
      <div className="flex h-full w-full items-center justify-center bg-muted/35 p-8 text-center text-xs text-muted-foreground">
        {prepared ? (
          <p role="note" className="max-w-[600px] whitespace-pre-line break-all">
            {prepared.error ?? "Cake can't play this file."}
          </p>
        ) : (
          <LoadingState label={`Loading ${name}`} />
        )}
      </div>
    </FullscreenSurface>
  );
});

const ShownArtifact = observer(function ShownArtifact({
  file: { source },
  behavior,
  navigation,
  onClose,
}: ShownFileProps) {
  const record =
    source.kind === "artifact"
      ? behavior.inlineArtifactPreviews?.shownRevision(source.reference)?.record
      : undefined;
  return (
    record && (
      <ArtifactHost
        record={record}
        presentation="fullscreen"
        navigation={navigation}
        stateSessionId={behavior.messageReferenceSessionId}
        openedFrom={behavior.messageReferenceSessionId ?? null}
        inlineWidgets={behavior.inlineWidgets}
        onOpenSourceLocation={behavior.openSourceLocation}
        onClose={onClose}
      />
    )
  );
});

function navigationOf(viewer: FileViewerStore): FullscreenNavigation | undefined {
  if (!viewer.navigable) return undefined;
  return {
    noun: nouns[viewer.type],
    position: viewer.position,
    previous: viewer.can("previous"),
    next: viewer.can("next"),
    moved: viewer.moved,
    go: (direction) => viewer.go(direction),
  };
}

/**
 * Adds the way to the other files of the same type in the conversation to a file that is open in
 * full screen. `image` or `children` shows the opened file; the others are shown in its place.
 */
export const FileViewer = observer(function FileViewer({
  file,
  type,
  onClose,
  image,
  children,
}: {
  /** Which of the message's files it is. Without it, or outside a chat, there are no others. */
  file: string | undefined;
  type: ConversationFileType | undefined;
  onClose(): void;
  image?: FullscreenImageSource;
  children?(navigation: FullscreenNavigation | undefined): ReactNode;
}) {
  const id = useId();
  const context = useContext(InlineArtifactContext);
  const behavior = context?.behavior;
  const partId = context?.partId;
  const chat = behavior?.store;
  const current = useRef(behavior);
  current.current = behavior;
  const scoped = behavior?.shownParts !== undefined;
  useLayoutEffect(() => {
    if (!chat || !partId || !file || !type) return;
    return chat.openFile({
      id,
      key: fileKey(partId, file),
      type,
      parts: scoped ? () => current.current?.shownParts ?? [] : undefined,
      artifacts: current.current?.inlineArtifactPreviews,
    });
  }, [chat, file, id, partId, scoped, type]);
  const viewer = chat?.fileViewers.find(({ props }) => props.opened.id === id);
  const navigation = viewer && navigationOf(viewer);
  const shown = viewer?.shown;
  if (shown?.source.kind !== "artifact" && (image || (shown && viewer?.type === "image")))
    return (
      <ShownImage
        opened={image}
        file={shown}
        behavior={behavior}
        navigation={navigation}
        onClose={onClose}
      />
    );
  if (!shown || !behavior || !navigation) return children?.(navigation);
  const props = { file: shown, behavior, navigation, onClose };
  return shown.source.kind === "artifact" ? (
    <ShownArtifact {...props} />
  ) : (
    <ShownMedia {...props} />
  );
});
