import { observer, useStore } from "r-state-tree/react";
import { countOf } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";

/** Asks what the sessions should change before their work goes back to them. */
export const MergeQueueReturnDialog = observer(function MergeQueueReturnDialog({
  projectPath,
}: {
  projectPath: string;
}) {
  const { mergeQueueStore: store, sessionMetadataStore } = useStore(RootStore);
  const { returning } = store;
  if (!returning) return null;
  const { sessionIds, note } = returning;
  const sending = store.isPending("return");
  const titles = sessionIds.map((id) => sessionMetadataStore.sessionTitle(id) ?? "Session");
  return (
    <DialogBackdrop
      aria-labelledby="merge-queue-return-title"
      aria-describedby="merge-queue-return-sessions"
      onClose={() => store.dropNote()}
    >
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void store.sendBack(projectPath);
          }}
        >
          <DialogTitle id="merge-queue-return-title">
            {`Send ${countOf(sessionIds.length, "session")} back`}
          </DialogTitle>
          <DialogDescription id="merge-queue-return-sessions">
            {titles.join(", ")}
          </DialogDescription>
          <Textarea
            className="mt-4"
            rows={4}
            dictation
            maxLength={16_384}
            autoFocus
            aria-label="What to change"
            placeholder="What should change before this merges?"
            value={note}
            onChange={(event) => store.editNote(event.target.value)}
          />
          <DialogFooter>
            <Button variant="ghost" disabled={sending} onClick={() => store.dropNote()}>
              Cancel
            </Button>
            <Button type="submit" disabled={sending || !note.trim()} aria-busy={sending}>
              Send back
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </DialogBackdrop>
  );
});
