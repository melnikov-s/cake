import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import type { Project } from "../models/Project";
import { hasMergeQueue } from "../lib/merge-queue-status";
import { cn } from "@/lib/utils";
import { Switch } from "./ui/switch";
import { IconSizeProvider } from "./ui/icon-size";
import { TooltipBubble, useTooltip } from "./ui/tooltip";
import { MergeResolveIcon } from "./ui/icons";

export function canShowAutoMerge(project: Project | undefined) {
  // With a merge queue, the queue says when batches start, and there is no second switch.
  return (
    project !== undefined &&
    project.settings.worktreeLanding !== "pull-request" &&
    !hasMergeQueue(project)
  );
}

/** Explicit project ownership only; never infer scope from window selection. */
export const AutoMergeToggle = observer(function AutoMergeToggle({
  projectPath,
}: {
  projectPath: string | undefined;
}) {
  const root = useStore(RootStore);
  const { anchor, show, hide } = useTooltip();
  if (!projectPath || !canShowAutoMerge(root.projectCatalogStore.find(projectPath))) return null;
  const store = root.autoMergeStore;
  const project = store.forProject(projectPath);
  const pendingTarget = store.pendingTarget(projectPath);
  const pending = pendingTarget !== undefined;
  const pendingLabel = pendingTarget ? "Enabling…" : "Disabling…";
  const enabled = project?.enabled ?? false;
  const scope =
    "Validated work directly delegated by this project’s Project Chat only. Never My sessions.";
  const status = pending ? pendingLabel : project?.status;
  const description = status ? `${status} — ${scope}` : scope;
  return (
    <label
      className={cn(
        "flex h-7 min-w-0 items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground",
        pending ? "cursor-wait" : "cursor-pointer",
      )}
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseLeave={hide}
      onMouseDown={hide}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) show(event.currentTarget);
      }}
      onBlur={hide}
    >
      <span aria-hidden="true" className={cn("flex shrink-0", enabled && "text-worktree-merged")}>
        <IconSizeProvider size="inline">
          <MergeResolveIcon />
        </IconSizeProvider>
      </span>
      <span className="truncate" role={pending ? "status" : undefined} aria-live="polite">
        {pending ? pendingLabel : "Auto-merge"}
      </span>
      <Switch
        checked={enabled}
        aria-label={`Auto-merge: ${enabled ? "on" : "off"}`}
        aria-description={description}
        aria-busy={pending}
        disabled={pending}
        onCheckedChange={() => void store.toggle(projectPath)}
      />
      {anchor && (
        <TooltipBubble
          label={`Auto-merge ${enabled ? "on" : "off"} — ${description}`}
          anchor={anchor}
          wrap
        />
      )}
    </label>
  );
});
