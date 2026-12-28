import { Callout } from "./ui/callout";
import { Button } from "./ui/button";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { LoadingState } from "./ui/loading-state";

export type ProjectAction = "remove-project" | "delete-resolved-worktrees";

export interface ResolvedWorktreePreview {
  readonly deleted: readonly string[];
  readonly kept: readonly { readonly name: string; readonly reason: string }[];
}

function WorktreePreview({ deleted, kept }: ResolvedWorktreePreview) {
  if (!deleted.length && !kept.length)
    return <p className="mt-4 text-sm text-muted-foreground">There are no resolved worktrees.</p>;
  return (
    <div className="mt-4 grid max-h-80 gap-4 overflow-y-auto text-sm">
      {deleted.length > 0 && (
        <section aria-label="Worktrees to delete" className="grid gap-1">
          <h3 className="font-medium text-foreground">Delete {deleted.length}</h3>
          <ul className="grid gap-1 text-muted-foreground">
            {deleted.map((name) => (
              <li key={name} className="break-words">
                {name}
              </li>
            ))}
          </ul>
        </section>
      )}
      {kept.length > 0 && (
        <section aria-label="Worktrees to keep" className="grid gap-1">
          <h3 className="font-medium text-foreground">Keep {kept.length}</h3>
          <ul className="grid gap-2">
            {kept.map(({ name, reason }) => (
              <li key={name} className="break-words text-foreground">
                {name}
                <span className="block text-xs leading-relaxed text-muted-foreground">
                  {reason}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function ProjectActionDialog({
  action,
  projectName,
  sessionCount,
  worktrees,
  busy,
  error,
  onCancel,
  onRemove,
  onDeleteResolvedWorktrees,
}: {
  action: ProjectAction;
  projectName: string;
  sessionCount: number;
  /** What deleting resolved worktrees would do now; absent until main has checked them. */
  worktrees?: ResolvedWorktreePreview;
  busy: boolean;
  error?: string;
  onCancel(): void;
  onRemove(deleteSessions: boolean): void;
  onDeleteResolvedWorktrees(): void;
}) {
  const removing = action === "remove-project";
  const titleId = "project-action-title";
  const descriptionId = "project-action-description";
  const progressLabel = removing ? "Removing project" : "Deleting worktrees";

  return (
    <DialogBackdrop
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onClose={() => {
        if (!busy) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle id={titleId}>
            {removing ? `Remove ${projectName}?` : "Delete resolved worktrees?"}
          </DialogTitle>
          <DialogDescription id={descriptionId}>
            {removing
              ? `Removing this project hides it and its ${sessionCount} session${sessionCount === 1 ? "" : "s"} from Cake. Adding the folder again restores them. You can instead permanently delete every session now.`
              : "Unmerged work stays on its branch. Restoring a session recreates its folder."}
          </DialogDescription>
        </DialogHeader>
        {!removing && worktrees && <WorktreePreview {...worktrees} />}
        {!removing && !worktrees && !error && (
          <div className="mt-4">
            <LoadingState label="Checking worktrees" variant="Dots" />
          </div>
        )}
        {error && <Callout variant="error">{error}</Callout>}
        <DialogFooter className="flex-wrap">
          {busy && <LoadingState label={progressLabel} variant="Dots" />}
          <Button variant="outline" size="sm" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          {removing ? (
            <>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => onRemove(false)}>
                Remove only
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => onRemove(true)}
              >
                Remove and delete sessions
              </Button>
            </>
          ) : (
            <Button
              variant="destructive"
              size="sm"
              disabled={busy || !worktrees?.deleted.length}
              onClick={onDeleteResolvedWorktrees}
            >
              Delete worktrees
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
}
