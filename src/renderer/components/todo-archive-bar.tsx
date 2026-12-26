import { observer } from "r-state-tree/react";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { ChevronIcon, ClockIcon } from "./ui/icons";
import { Callout } from "./ui/callout";

export const TodoArchiveBar = observer(function TodoArchiveBar({
  store,
}: {
  store: ProjectTodosStore;
}) {
  const { archive } = store;
  return (
    <div className="border-t border-hairline-subtle px-2.5 pt-1.5 pb-[max(0.375rem,var(--safe-bar))] text-xs text-muted-foreground">
      {archive.error && (
        <Callout variant="error" role="alert">
          {archive.error}
          <Button variant="ghost" size="sm" onClick={() => archive.retry()}>
            Retry
          </Button>
        </Callout>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-1">
        <Button
          variant="ghost"
          size="sm"
          iconSize="inline"
          className="gap-1.5 px-1.5 text-xs font-normal text-muted-foreground"
          aria-expanded={archive.expanded}
          onClick={() => store.toggleArchive()}
        >
          <ClockIcon />
          {archive.expanded ? "Hide completed" : "Show completed"}
        </Button>
        {archive.expanded && !archive.error && (
          <div className="flex items-center gap-0.5 tabular-nums" aria-busy={archive.loading}>
            <span className="px-1" aria-live="polite">
              {archive.loading
                ? "Loading…"
                : archive.total
                  ? `${archive.offset + 1}–${archive.offset + archive.rows.length} of ${archive.total}`
                  : "No completed to-dos"}
            </span>
            {(archive.offset > 0 || archive.hasNext) && (
              <>
                <IconButton
                  tooltip="Previous completed to-dos"
                  iconSize="inline"
                  disabled={archive.loading || archive.offset === 0}
                  onClick={() => archive.move(-1)}
                >
                  <ChevronIcon className="rotate-90" />
                </IconButton>
                <IconButton
                  tooltip="Next completed to-dos"
                  iconSize="inline"
                  disabled={archive.loading || !archive.hasNext}
                  onClick={() => archive.move(1)}
                >
                  <ChevronIcon className="-rotate-90" />
                </IconButton>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
