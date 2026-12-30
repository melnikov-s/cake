import { observer, useStore } from "r-state-tree/react";
import type { CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";
import type { ArtifactWindowState } from "../../contracts/artifacts/artifact-window";
import { decodeArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import { RootStore } from "../stores/RootStore";
import { IconButton } from "./ui/icon-button";
import { OpenInWindowIcon } from "./ui/icons";

/** Absent where Cake can't open windows. */
export const OpenArtifactWindowButton = observer(function OpenArtifactWindowButton({
  artifact,
  sessionId,
  state,
  onOpened,
}: {
  artifact: Pick<CakeArtifactV1, "id" | "title">;
  /** The chat that shows the artifact, never the one that created it. */
  sessionId?: string;
  state?: ArtifactWindowState;
  onOpened?(): void;
}) {
  const root = useStore(RootStore);
  if (!root.canOpenArtifactWindow) return null;
  const open = async () => {
    try {
      await root.openArtifactWindow(decodeArtifactLineageId(artifact.id), sessionId, state);
      onOpened?.();
    } catch (error) {
      root.toastStore.show({
        tone: "error",
        title: "Could not open the artifact in its own window",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
  return (
    <IconButton
      tooltip="Open in its own window"
      ariaLabel={`Open ${artifact.title ?? artifact.id} in its own window`}
      onClick={() => void open()}
    >
      <OpenInWindowIcon />
    </IconButton>
  );
});
