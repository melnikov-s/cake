import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "./ui/dialog";

/** Asks before finished work goes on the fast track, because it merges at once. */
export const FastTrackDialog = observer(function FastTrackDialog() {
  const root = useStore(RootStore);
  const store = root.sessionManagementStore;
  const { fastTracking, savingFastTrack } = store;
  if (!fastTracking) return null;
  const title = root.sessionMetadataStore.sessionTitle(fastTracking.sessionId) ?? "this session";
  return (
    <DialogBackdrop
      aria-labelledby="fast-track-title"
      aria-describedby="fast-track-description"
      onClose={() => store.dropFastTrack()}
    >
      <DialogContent>
        <DialogTitle id="fast-track-title">Merge “{title}” now?</DialogTitle>
        <DialogDescription id="fast-track-description" className="mt-2">
          This work is finished. On the fast track it merges right away, without the full check
          together with other work.
          {fastTracking.inBatch && " The running batch goes on without it and checks again."}
        </DialogDescription>
        <DialogFooter>
          <Button variant="ghost" disabled={savingFastTrack} onClick={() => store.dropFastTrack()}>
            Cancel
          </Button>
          <Button
            disabled={savingFastTrack}
            aria-busy={savingFastTrack}
            onClick={() => void store.confirmFastTrack()}
          >
            Merge on fast track
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});
