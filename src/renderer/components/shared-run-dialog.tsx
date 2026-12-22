import { useEffect, useId, useRef, useState } from "react";
import { observer } from "r-state-tree/react";
import { describeSharedRun, type SharedRun } from "../../contracts/conversations/shared-run";
import type { SharedRunPromptStore } from "../stores/SharedRunPromptStore";
import { Button } from "./ui/button";
import {
  DialogBackdrop,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

/** Asked only when a stop would end other people's work too. */
export const SharedRunDialog = observer(function SharedRunDialog({
  store,
}: {
  store: SharedRunPromptStore;
}) {
  return store.run ? <SharedRunQuestion store={store} run={store.run} /> : null;
});

const SharedRunQuestion = observer(function SharedRunQuestion({
  store,
  run,
}: {
  store: SharedRunPromptStore;
  run: SharedRun;
}) {
  const id = useId();
  const keepRunning = useRef<HTMLButtonElement>(null);
  const [opener] = useState(() => document.activeElement);
  // The safe answer has focus, so a held or repeated key cannot stop anyone's work.
  useEffect(() => {
    keepRunning.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);
  const sending = store.purpose === "send";
  return (
    <DialogBackdrop
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-people`}
      onClose={() => store.dismiss()}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        store.dismiss();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle id={`${id}-title`}>
            {sending ? "Stop this shared run and send?" : "Stop this shared run?"}
          </DialogTitle>
        </DialogHeader>
        <div id={`${id}-people`} className="mt-3 grid gap-2 text-sm [overflow-wrap:anywhere]">
          {store.changed && <p>Someone joined while you were deciding.</p>}
          <p>{describeSharedRun(run)} Stopping it ends their work too.</p>
        </div>
        <DialogFooter>
          <Button ref={keepRunning} variant="outline" size="sm" onClick={() => store.dismiss()}>
            Keep running
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={store.confirming}
            onClick={() => void store.confirm()}
          >
            {sending ? "Stop and send" : "Stop run"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});
