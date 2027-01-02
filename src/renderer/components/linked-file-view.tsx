import { useState } from "react";
import { observer } from "r-state-tree/react";
import { Button } from "@/components/ui/button";
import type {
  PreparedFile,
  SessionPresentationStore,
  UnshownFile,
} from "../stores/SessionPresentationStore";
import { FileCard, formatBytes } from "./file-card";
import { FullscreenSurface, type FullscreenNavigation } from "./fullscreen-surface";
import { MediaPlayer } from "./media-player";

/** What this device can do with a file that Cake can't show on it. */
const LinkedFileCard = observer(function LinkedFileCard({
  store,
  file,
  problem,
}: {
  store: SessionPresentationStore;
  file: Omit<UnshownFile, "viewer">;
  problem: string;
}) {
  const local = store.linkedFilesAreLocal;
  return (
    <FileCard
      name={file.path.split("/").at(-1) ?? file.path}
      detail={file.folder ? problem : `${problem} ${formatBytes(file.byteSize)}.`}
    >
      {local && (
        <>
          <Button variant="outline" size="sm" onClick={() => void store.openInDefaultApp(file)}>
            Open in default app
          </Button>
          <Button variant="outline" size="sm" onClick={() => void store.showInFinder(file)}>
            Show in Finder
          </Button>
        </>
      )}
      {!local && !file.folder && (
        <Button variant="outline" size="sm" onClick={() => void store.downloadLinkedFile(file)}>
          Download file
        </Button>
      )}
    </FileCard>
  );
});

/** A linked file that is streamed to a player, or that only another device or app can show. */
export function LinkedFileView({
  store,
  preview,
  navigation,
  onClose,
}: {
  store: SessionPresentationStore;
  preview: Extract<PreparedFile, { viewer: "media" | "external" }>;
  navigation?: FullscreenNavigation;
  onClose(): void;
}) {
  const [failedToken, setFailedToken] = useState<string>();
  const failed = failedToken === preview.token;
  const media = preview.viewer === "media";
  return (
    <FullscreenSurface
      eyebrow={media ? (preview.mediaType === "audio" ? "Audio" : "Video") : "File"}
      mode="canvas"
      title={preview.path}
      navigation={navigation}
      onClose={onClose}
    >
      <div className="flex h-full w-full items-center justify-center bg-muted/35 p-8 phone:p-4">
        {media && !failed ? (
          <div
            className={
              preview.mediaType === "audio"
                ? "w-full max-w-2xl"
                : "flex h-full w-full max-w-6xl items-center justify-center"
            }
          >
            <MediaPlayer
              key={preview.token}
              mediaType={preview.mediaType}
              src={store.linkedFileAddress(preview.token)}
              title={preview.path}
              onError={() => setFailedToken(preview.token)}
            />
          </div>
        ) : (
          <div className="w-full max-w-md">
            <LinkedFileCard
              store={store}
              file={media ? { ...preview, folder: false } : preview}
              problem={
                media
                  ? "Cake can't play this file."
                  : preview.folder
                    ? "This folder is on the computer that runs Cake. Open it there."
                    : "Cake can't show this file. It is on the computer that runs Cake."
              }
            />
          </div>
        )}
      </div>
    </FullscreenSurface>
  );
}
