import { observer, useStore } from "r-state-tree/react";
import { mergeBatchStartLabels } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { Input } from "../ui/input";
import { SegmentedControlButton, SegmentedControlGroup } from "../ui/segmented-control";

/** When batches of this project start, and how long the timer collects work for one. */
export const MergeBatchStartControl = observer(function MergeBatchStartControl({
  projectPath,
}: {
  projectPath: string;
}) {
  const { mergeQueueStore: store, projectCatalogStore, sessionMetadataStore } = useStore(RootStore);
  const start = store.batchStart(projectPath);
  const switching = store.switchingBatchStart(projectPath);
  const managerId = store.managerOf(projectPath);
  const timed = start === "automatic" && managerId === undefined;
  const valid = store.batchMinutesValid(projectPath);
  const nameOf = (path: string) => projectCatalogStore.nameForPath(path);
  // Projects on one repository share a queue, and each has its own setting and time.
  const others = store.projectPaths(projectPath).filter((path) => path !== projectPath);
  const label = others.length ? `Start batches of ${nameOf(projectPath)}` : "Start batches";
  return (
    <div className="grid min-w-0 gap-2 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span>{label}</span>
        <SegmentedControlGroup size="sm" aria-label={label} aria-busy={switching}>
          {(["automatic", "manual"] as const).map((option) => (
            <SegmentedControlButton
              key={option}
              size="sm"
              active={start === option}
              disabled={switching}
              onClick={() => void store.setBatchStart(projectPath, option)}
            >
              {mergeBatchStartLabels[option]}
            </SegmentedControlButton>
          ))}
        </SegmentedControlGroup>
        {timed && (
          <label className="flex items-center gap-2">
            Collect for
            <Input
              size="sm"
              inputMode="numeric"
              className="w-14 shrink-0 tabular-nums"
              aria-label="Minutes to collect sessions"
              aria-invalid={!valid}
              title={valid ? undefined : "From 0 to 1440 minutes"}
              value={store.batchMinutesText(projectPath)}
              onChange={(event) => store.editBatchMinutes(projectPath, event.target.value)}
              onBlur={() => void store.saveBatchMinutes(projectPath)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void store.saveBatchMinutes(projectPath);
                if (event.key === "Escape") store.dropBatchMinutes(projectPath);
              }}
            />
            min
          </label>
        )}
      </div>
      {start === "automatic" && managerId !== undefined && (
        <p>{`${sessionMetadataStore.sessionTitle(managerId) ?? "The merge manager"} decides what merges and when.`}</p>
      )}
      {others.map((path) => (
        <p key={path}>
          {store.batchStart(path) === "manual"
            ? `${nameOf(path)} waits for you to start.`
            : store.managerOf(path) !== undefined
              ? `A merge manager decides for ${nameOf(path)}.`
              : `${nameOf(path)} collects for ${store.batchMinutes(path)} min. The first time that runs out starts the batch.`}
        </p>
      ))}
    </div>
  );
});
