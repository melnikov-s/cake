import { observer, useStore } from "r-state-tree/react";
import { countOf } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { useFormRecording } from "../form-recording";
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
  const recording = useFormRecording();
  if (!returning) return null;
  const { sessionIds, note } = returning;
  const members = store.queue(projectPath).sessions.filter((session) => session.inBatch);
  const affected = members.filter(({ sessionId }) => sessionIds.includes(sessionId)).length;
  const sending = store.isPending("return");
  const close = () => recording.leave(() => store.dropNote());
  const titles = sessionIds.map((id) => sessionMetadataStore.sessionTitle(id) ?? "Session");
  return (
    <DialogBackdrop
      aria-labelledby="merge-queue-return-title"
      aria-describedby="merge-queue-return-sessions merge-queue-return-effect"
      onClose={close}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            recording.submit(() => void store.sendBack(projectPath));
          }}
        >
          <DialogTitle id="merge-queue-return-title">
            {`Request changes from ${countOf(sessionIds.length, "session")}`}
          </DialogTitle>
          <DialogDescription
            id="merge-queue-return-sessions"
            className="mt-2 text-sm font-medium wrap-anywhere text-foreground"
          >
            {titles.join(", ")}
          </DialogDescription>
          <DialogDescription
            id="merge-queue-return-effect"
            className="mt-2 text-sm leading-relaxed text-foreground/80"
          >
            {sessionIds.length === 1
              ? "This session leaves the queue and gets your note. It can rejoin when it reports ready again."
              : "These sessions leave the queue and each gets your note. They can rejoin when they report ready again."}
            {affected > 0
              ? affected === members.length
                ? " This ends the current batch."
                : " Cake will check the remaining sessions without this work."
              : members.length > 0 && " The current batch continues unchanged."}
          </DialogDescription>
          <Textarea
            className="mt-4"
            rows={4}
            dictation
            maxLength={16_384}
            autoFocus
            aria-label="What to change"
            data-dictation-submission-owner={recording.owner}
            placeholder="What should change before this merges?"
            value={note}
            onChange={(event) => store.editNote(event.target.value)}
          />
          <DialogFooter>
            <Button variant="ghost" disabled={sending} onClick={close}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={sending || (!note.trim() && !recording.active)}
              aria-busy={sending}
            >
              Request changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      {recording.confirmation}
    </DialogBackdrop>
  );
});
