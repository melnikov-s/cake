import { observer } from "r-state-tree/react";
import type { ProjectRepointStore } from "../stores/ProjectRepointStore";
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

/** Moves a registered Project, with all its sessions and settings, to another checkout. */
export const ProjectRepointDialog = observer(function ProjectRepointDialog({
  store,
  projectName,
}: {
  store: ProjectRepointStore;
  projectName: string;
}) {
  const { projectPath, newPath, busy, error, restartRequired } = store;
  if (!projectPath) return null;
  const titleId = "project-repoint-title";
  const descriptionId = "project-repoint-description";
  return (
    <DialogBackdrop
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onClose={() => store.close()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle id={titleId}>Change folder for {projectName}?</DialogTitle>
          <DialogDescription id={descriptionId}>
            {restartRequired
              ? "The change is saved. Restart the Cake server to apply it."
              : "Its Project Chat, sessions, worktrees, to-dos and settings move to the new folder. Files are not copied. Cake restarts to apply it, stopping running work in every project."}
          </DialogDescription>
        </DialogHeader>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
          <dt className="text-muted-foreground">Current</dt>
          <dd className="font-mono text-xs leading-5 break-all">{projectPath}</dd>
          <dt className="text-muted-foreground">New</dt>
          <dd className="font-mono text-xs leading-5 break-all">{newPath ?? "—"}</dd>
        </dl>
        {error && <Callout variant="error">{error}</Callout>}
        <DialogFooter className="flex-wrap">
          {busy && <LoadingState label="Changing folder" variant="Dots" />}
          <Button variant="outline" size="sm" disabled={busy} onClick={() => store.close()}>
            {restartRequired ? "Close" : "Cancel"}
          </Button>
          {!restartRequired && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void store.chooseFolder()}
              >
                Choose Folder…
              </Button>
              <Button size="sm" disabled={busy || !newPath} onClick={() => void store.apply()}>
                Change and Restart
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});
