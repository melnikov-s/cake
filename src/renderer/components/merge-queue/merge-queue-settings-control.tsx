import { useRef } from "react";
import { observer, useStore } from "r-state-tree/react";
import {
  automaticBatchHelp,
  mergeBatchLabels,
  mergeBatchFields,
  mergeBatchSummary,
  type MergeBatchField,
} from "../../lib/merge-batch-settings";
import { mergeBatchStartLabels } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { SettingsGroup } from "../settings/settings-section";
import { SettingsRow } from "../settings/settings-row";
import { SettingsToggle } from "../settings/settings-toggle";
import { autoMergeScope } from "../auto-merge-toggle";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { SettingsIcon } from "../ui/icons";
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
    <SettingsRow control="fit" label={label} error={problem}>
      {(props) => (
        <Input
          {...props}
          size="sm"
          inputMode="numeric"
          className="w-14 shrink-0 tabular-nums"
          placeholder={field === "mergeBatchTriggerSessions" ? "Off" : undefined}
          value={store.batchTexts(projectPath)[field]}
          onChange={(event) => store.editBatchText(projectPath, field, event.target.value)}
          onBlur={() => void store.saveBatchTexts(projectPath)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void store.saveBatchTexts(projectPath);
            if (event.key === "Escape") store.dropBatchText(projectPath, field);
          }}
        />
      )}
    </SettingsRow>
  );
});

/** What joins this project's queue, whether it has one, and when its batches start. */
export const MergeQueueSettingsControl = observer(function MergeQueueSettingsControl({
  projectPath,
}: {
  projectPath: string;
}) {
  const {
    mergeQueueStore: store,
    autoMergeStore,
    projectCatalogStore,
    sessionMetadataStore,
  } = useStore(RootStore);
  const focused = useRef<HTMLInputElement | null>(null);
  const start = store.batchStart(projectPath);
  const switching = store.switchingBatchStart(projectPath);
  const managerId = store.managerOf(projectPath);
  const timed = start === "automatic" && managerId === undefined;
  const nameOf = (path: string) => projectCatalogStore.nameForPath(path);
  // Projects on one repository share a queue, and each has its own setting and time.
  const others = store.projectPaths(projectPath).filter((path) => path !== projectPath);
  const label = others.length ? `Start batches of ${nameOf(projectPath)}` : "Start batches";
  return (
    <Popover
      onOpenChange={(open) => {
        // An outside press dismisses on pointerdown, before the input would blur and save.
        if (!open) focused.current?.blur();
      }}
    >
      <PopoverTrigger size="sm" variant="ghost" className="gap-1.5 text-foreground">
        <SettingsIcon /> Settings
      </PopoverTrigger>
      <PopoverContent
        onFocus={(event) => {
          focused.current = event.target instanceof HTMLInputElement ? event.target : null;
        }}
        align="end"
        aria-label="Merge queue settings"
        className="grid w-[28rem] gap-3 p-4 text-xs text-foreground/80"
      >
        <h2 className="text-base font-semibold text-foreground">Merge queue settings</h2>
        <SettingsGroup>
          <SettingsToggle
            label="Auto-merge"
            description={autoMergeScope(true)}
            checked={
              autoMergeStore.pendingTarget(projectPath) ??
              autoMergeStore.forProject(projectPath)?.enabled ??
              false
            }
            disabled={autoMergeStore.pendingTarget(projectPath) !== undefined}
            onChange={(enabled) => void autoMergeStore.set(projectPath, enabled)}
          />
          <SettingsToggle
            label="Merge queue"
            description={
              managerId !== undefined
                ? "The merge manager needs it."
                : store.batchSettings(projectPath)?.mergeCheckCommand.trim()
                  ? "Off merges each session directly. The check command stays saved."
                  : "Needs a check command, in Project settings."
            }
            checked={store.queueEnabled(projectPath)}
            disabled={
              managerId !== undefined ||
              !store.batchSettings(projectPath)?.mergeCheckCommand.trim() ||
              store.switchingQueue(projectPath)
            }
            onChange={(enabled) => void store.setQueueEnabled(projectPath, enabled)}
          />
          <SettingsRow label={<span className="wrap-anywhere">{label}</span>} control="fit">
            <SegmentedControlGroup
              size="sm"
              className="phone:max-w-48"
              aria-label={label}
              aria-busy={switching}
            >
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
          </SettingsRow>
          {timed &&
            mergeBatchFields.map((field) => (
              <BatchField
                key={field}
                projectPath={projectPath}
                field={field}
                label={mergeBatchLabels[field]}
              />
            ))}
        </SettingsGroup>
        {timed && <p>{automaticBatchHelp}</p>}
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
      </PopoverContent>
    </Popover>
  );
});
