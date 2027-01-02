import { observer } from "r-state-tree/react";
import type { AutomationsStore } from "../../stores/AutomationsStore";
import { Button } from "../ui/button";
import { DialogBackdrop, DialogContent, DialogFooter, DialogTitle } from "../ui/dialog";

/** Asked only while it runs: archiving alone does not stop anything. */
export const AutomationArchiveDialog = observer(function AutomationArchiveDialog({
  store,
}: {
  store: AutomationsStore;
}) {
  const { archiveConfirmationId: id } = store;
  if (!id) return null;
  const dismiss = () => store.dismissArchiveConfirmation();
  return (
    <DialogBackdrop
      aria-label="Archive automation"
      onClose={dismiss}
      onKeyDown={(event) => {
        if (event.key === "Escape") dismiss();
      }}
    >
      <DialogContent>
        <DialogTitle>Archive automation</DialogTitle>
        <p className="mt-4 text-sm">
          Let running sessions finish, or stop them? Queued runs will be canceled.
        </p>
        <DialogFooter>
          <Button variant="ghost" autoFocus onClick={dismiss}>
            Cancel
          </Button>
          <Button
            variant="outline"
            disabled={store.changing}
            onClick={() => void store.archive(id, "let-finish")}
          >
            Let finish
          </Button>
          <Button
            variant="destructive"
            disabled={store.changing}
            onClick={() => void store.archive(id, "stop")}
          >
            Stop and archive
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});
