import { observer } from "r-state-tree/react";
import { describeBackgroundWork } from "../../contracts/conversations/background-work";
import type { ChatConfigurationStore } from "../stores/ChatConfigurationStore";
import { Button } from "./ui/button";
import {
  DialogBackdrop,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { StopWorkDialog } from "./stop-work-dialog";

/** Explicit consent before sharing dialogue or ending background work. */
export const ModelSwitchDialog = observer(function ModelSwitchDialog({
  configuration,
}: {
  configuration: ChatConfigurationStore;
}) {
  const { workToStop, pendingHandoff } = configuration;
  if (pendingHandoff) {
    const target = configuration.browser.nameOf(pendingHandoff.integration ?? "pi");
    const cancel = () => configuration.cancelHandoff();
    return (
      <DialogBackdrop
        role="alertdialog"
        aria-label={`Hand off to ${target}?`}
        onClose={cancel}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            cancel();
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Hand off to {target}?</DialogTitle>
          </DialogHeader>
          <p className="mt-3 text-sm">
            {target} will receive recent messages and replies as text, with links to the original
            sessions. You’ll continue in a new linked session. This one will become read-only.
          </p>
          <DialogFooter>
            <Button autoFocus variant="outline" size="sm" onClick={cancel}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => void configuration.confirmHandoff()}>
              Hand off
            </Button>
          </DialogFooter>
        </DialogContent>
      </DialogBackdrop>
    );
  }
  if (!workToStop) return null;
  return (
    <StopWorkDialog
      title="Change the model and stop background work?"
      keep="Keep current model"
      stop="Change model"
      onKeep={() => configuration.keepModel()}
      onStop={() => void configuration.confirmSwitch()}
    >
      <p>
        The current model still has {describeBackgroundWork(workToStop)} running. The new model
        starts with your next message. That stops them, and their unfinished work is lost.
      </p>
    </StopWorkDialog>
  );
});
