import { observer, useStore } from "r-state-tree/react";
import type { InterruptedWork } from "../../contracts/application/source-update";
import { RootStore } from "../stores/RootStore";
import { CopyErrorDetailsButton } from "./copy-error-details-button";
import { sourceUpdateSteps } from "./source-update-button";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { LoadingState } from "./ui/loading-state";

const sessions = (count: number) => `${count} ${count === 1 ? "session" : "sessions"}`;

/** What the restart does to the work that runs now. */
function interruption({ sessions: working, backgroundCommands }: InterruptedWork) {
  const effects = [
    working > 0 && `interrupts work in ${sessions(working)}`,
    backgroundCommands > 0 && `stops background commands in ${sessions(backgroundCommands)}`,
  ].filter(Boolean);
  return effects.length ? `The restart ${effects.join(" and ")}.` : undefined;
}

export const SourceUpdateDialog = observer(function SourceUpdateDialog() {
  const store = useStore(RootStore).sourceUpdateStore;
  const { update } = store;
  if (!store.dialogOpen || update.status === "none") return null;
  const interrupted = interruption(store.work);
  const titleId = "source-update-title";
  const descriptionId = "source-update-description";
  return (
    <DialogBackdrop
      role={update.status === "available" ? "alertdialog" : "dialog"}
      aria-labelledby={titleId}
      aria-describedby={interrupted ? descriptionId : undefined}
      onClose={() => store.close()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle id={titleId}>
            {update.status === "available"
              ? "Update Cake?"
              : update.status === "updating"
                ? "Updating Cake"
                : "Cake could not be updated"}
          </DialogTitle>
          {interrupted && <DialogDescription id={descriptionId}>{interrupted}</DialogDescription>}
        </DialogHeader>
        {update.status === "updating" && (
          <div className="mt-4">
            <LoadingState
              label={sourceUpdateSteps[update.step]}
              variant="Dots"
              startedAt={update.startedAt}
            />
          </div>
        )}
        {update.status === "failed" && (
          <Callout variant="error" role="alert" className="mt-4">
            <span className="whitespace-pre-wrap">{update.message}</span>
            {update.details && (
              <>
                <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background px-2.5 py-2 font-mono text-xs leading-normal">
                  {update.details}
                </pre>
                <CopyErrorDetailsButton details={`${update.message}\n\n${update.details}`} />
              </>
            )}
          </Callout>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => store.close()}>
            {update.status === "available" ? "Cancel" : "Close"}
          </Button>
          {update.status !== "updating" && (
            <Button size="sm" onClick={() => void store.start()}>
              {update.status === "failed" ? "Try again" : "Update"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});
