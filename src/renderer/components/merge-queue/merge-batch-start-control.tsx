import { observer, useStore } from "r-state-tree/react";
import {
  mergeBatchSizeLabels,
  mergeBatchSummary,
  type MergeBatchField,
} from "../../lib/merge-batch-settings";
import { mergeBatchStartLabels } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { Input } from "../ui/input";
import { SegmentedControlButton, SegmentedControlGroup } from "../ui/segmented-control";

const BatchField = observer(function BatchField({
  projectPath,
  field,
  label,
}: {
  projectPath: string;
  field: MergeBatchField;
  label: string;
}) {
  const { mergeQueueStore: store } = useStore(RootStore);
  const problem = store.batchProblems(projectPath)[field];
  return (
    <Input
      size="sm"
      inputMode="numeric"
      className="w-14 shrink-0 tabular-nums"
      aria-label={label}
      aria-invalid={problem !== undefined}
      title={problem}
      placeholder={field === "mergeBatchTriggerSessions" ? "Off" : undefined}
      value={store.batchTexts(projectPath)[field]}
      onChange={(event) => store.editBatchText(projectPath, field, event.target.value)}
      onBlur={() => void store.saveBatchTexts(projectPath)}
      onKeyDown={(event) => {
        if (event.key === "Enter") void store.saveBatchTexts(projectPath);
        if (event.key === "Escape") store.dropBatchText(projectPath, field);
      }}
    />
  );
});

/** When batches of this project start by themselves, or that only the user starts them. */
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
  const problems = store.batchProblems(projectPath);
  const sizeProblem = problems.mergeBatchTriggerSessions ?? problems.mergeBatchMinimumSessions;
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
            <BatchField
              projectPath={projectPath}
              field="mergeBatchMinutes"
              label="Minutes to collect sessions"
            />
            min
          </label>
        )}
      </div>
      {timed && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex items-center gap-2">
            Start right away at
            <BatchField
              projectPath={projectPath}
              field="mergeBatchTriggerSessions"
              label={mergeBatchSizeLabels.mergeBatchTriggerSessions}
            />
            sessions
          </label>
          <label className="flex items-center gap-2">
            Wait for at least
            <BatchField
              projectPath={projectPath}
              field="mergeBatchMinimumSessions"
              label={mergeBatchSizeLabels.mergeBatchMinimumSessions}
            />
            sessions
          </label>
          {sizeProblem && (
            <p role="alert" className="w-full text-destructive">
              {sizeProblem}
            </p>
          )}
        </div>
      )}
      {start === "automatic" && managerId !== undefined && (
        <p>{`${sessionMetadataStore.sessionTitle(managerId) ?? "The merge manager"} decides what merges and when.`}</p>
      )}
      {others.map((path) => (
        <p key={path}>
          {store.batchStart(path) === "manual"
            ? `${nameOf(path)} waits for you to start.`
            : store.managerOf(path) !== undefined
              ? `A merge manager decides for ${nameOf(path)}.`
              : `${nameOf(path)} ${mergeBatchSummary(store.batchSettings(path))}. The first project that is ready starts the batch.`}
        </p>
      ))}
    </div>
  );
});
