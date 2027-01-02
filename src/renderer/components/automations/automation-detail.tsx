import { useState, type ReactNode } from "react";
import { observer, useStore } from "r-state-tree/react";
import type {
  Automation,
  AutomationDefinition,
} from "../../../contracts/automations/automation-data";
import { contextProjectPath } from "../../../contracts/automations/automation-data";
import type { AutomationTriggerResult } from "../../../contracts/automations/automation-control";
import { RootStore } from "../../stores/RootStore";
import type { AutomationEntry } from "../../lib/automation-groups";
import { describeTrigger } from "../../lib/automation-text";
import { countdown, sentence } from "../../lib/waiting-message";
import { useNow } from "../../hooks/use-now";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { MenuButton } from "../ui/context-menu";
import { IconButton } from "../ui/icon-button";
import { MoreIcon, ReloadIcon } from "../ui/icons";
import { LoadingState } from "../ui/loading-state";
import { SegmentedControlButton, SegmentedControlGroup } from "../ui/segmented-control";
import { ShortTime } from "../ui/short-time";
import { AutomationListCrumb } from "./automation-history-panel";
import { AutomationNotes } from "./automation-notes";
import { AutomationIndicator, AutomationRowStatus } from "./automation-row-status";
import { AutomationRuns } from "./automation-runs";

const panes = { runs: "Runs", task: "Task", notes: "Notes" } as const;

/** One automation in the tab: what it is, what can be done with it, and its runs. */
export const AutomationDetail = observer(function AutomationDetail({
  entry,
}: {
  entry: AutomationEntry;
}) {
  const root = useStore(RootStore);
  const { automationsStore: store } = root;
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const { automation } = entry;
  const { detail } = store;
  const error = store.error ?? store.detailError ?? store.catalog.observationError;
  return (
    <div
      ref={setScroller}
      role="region"
      aria-label={`Automation ${automation.name}`}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 pt-2 pb-safe-4"
    >
      <div>
        <AutomationListCrumb onBack={() => store.showList()} />
        <h2 className="text-sm leading-5 font-semibold wrap-anywhere">{automation.name}</h2>
        <div className="mt-1 flex gap-2">
          <AutomationIndicator group={entry.group} />
          <AutomationRowStatus entry={entry} />
        </div>
      </div>
      {error && (
        <Callout variant="error" role="alert">
          {error}
        </Callout>
      )}
      <AutomationActions entry={entry} detail={detail} />
      {store.lastTrigger && (
        <p className="text-xs" role="status">
          {describeTriggerResult(store.lastTrigger)}
        </p>
      )}
      {detail && <Facts automation={detail} scheduledAt={automation.nextScheduledAt} />}
      <nav className="flex items-center" aria-label="Automation panes">
        <SegmentedControlGroup size="sm">
          {(["runs", "task", "notes"] as const).map((pane) => (
            <SegmentedControlButton
              key={pane}
              size="sm"
              active={store.pane === pane}
              onClick={() => void store.showPane(pane)}
            >
              {panes[pane]}
            </SegmentedControlButton>
          ))}
        </SegmentedControlGroup>
        {store.pane === "notes" && !store.notes.selected && (
          <IconButton
            tooltip="Refresh notes"
            className="ml-auto"
            disabled={store.notes.loading}
            onClick={() => void store.notes.load()}
          >
            <ReloadIcon />
          </IconButton>
        )}
      </nav>
      {store.pane === "runs" ? (
        <AutomationRuns scroller={scroller} />
      ) : store.pane === "notes" ? (
        <AutomationNotes store={store.notes} scroller={scroller} />
      ) : detail ? (
        <Task definition={detail.definition} onEdit={() => edit(root, detail)} />
      ) : (
        !store.detailError && <LoadingState label="Loading automation" />
      )}
    </div>
  );
});

const edit = (root: RootStore, { id }: Pick<Automation, "id">) =>
  void root.navigationStore.editAutomation(id);

function describeTriggerResult(result: AutomationTriggerResult) {
  switch (result._tag) {
    case "queued":
      return "Run queued";
    case "started":
      return "Run started";
    case "skipped":
    case "blocked":
      return `Run ${result._tag}: ${result.reason}`;
  }
}

const AutomationActions = observer(function AutomationActions({
  entry: { automation, kept },
  detail,
}: {
  entry: AutomationEntry;
  detail: Automation | undefined;
}) {
  const root = useStore(RootStore);
  const { automationsStore: store, automationSessionsStore: runs } = root;
  const { id, state, waitsFor } = automation;
  if (!id) return null;
  const webhook = waitsFor?._tag === "Webhook";
  const resume = { paused: "Resume", suspended: "Retry activation", archived: "Restore" } as const;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {kept.length > 0 && (
        <Button
          size="sm"
          disabled={runs.changing}
          onClick={() =>
            void runs.setResolved(
              kept.map(({ sessionId }) => sessionId),
              true,
            )
          }
        >
          {kept.length === 1 ? "Resolve" : `Resolve ${kept.length} runs`}
        </Button>
      )}
      {(state._tag === "active" || state._tag === "paused") && (
        <Button
          size="sm"
          variant="outline"
          disabled={store.changing}
          onClick={() => void store.runNow(id)}
        >
          Run now
        </Button>
      )}
      {state._tag !== "active" && (
        <Button
          size="sm"
          variant="outline"
          disabled={store.changing}
          onClick={() => void store.activate(id)}
        >
          {webhook && state._tag !== "archived" ? "Enable webhook" : resume[state._tag]}
        </Button>
      )}
      {(state._tag === "active" || state._tag === "suspended") && (
        <Button
          size="sm"
          variant="outline"
          disabled={store.changing}
          onClick={() => void store.pause(id)}
        >
          Pause
        </Button>
      )}
      <MenuButton
        tooltip="More actions"
        menuLabel={`More actions: ${automation.name}`}
        items={[
          { label: "Edit", onSelect: () => edit(root, detail ?? { id }) },
          ...(state._tag === "archived"
            ? []
            : [
                {
                  label: "Archive",
                  disabled: store.changing,
                  onSelect: () => void store.requestArchive(id),
                },
              ]),
        ]}
      >
        <MoreIcon />
      </MenuButton>
    </div>
  );
});

const Facts = observer(function Facts({
  automation: { definition, state },
  scheduledAt,
}: {
  automation: Automation;
  scheduledAt: string | undefined;
}) {
  const root = useStore(RootStore);
  const projectPath = contextProjectPath(definition.context);
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs leading-4 touch:leading-5">
      {root.workspaceNavigatorStore.projectPath === undefined && (
        <Fact name="Project">
          {projectPath ? root.projectCatalogStore.nameForPath(projectPath) : "No project"}
        </Fact>
      )}
      <Fact name="When">{describeTrigger(definition)}</Fact>
      {state._tag === "active" && scheduledAt && (
        <Fact name="Next">
          <Next at={scheduledAt} />
        </Fact>
      )}
      <Fact name="Model">
        <ModelName configuration={definition.task.configuration} />
      </Fact>
      <Fact name="Afterwards">
        {definition.completion === "keep-for-review"
          ? "Keep for review"
          : "Resolve when it succeeds"}
      </Fact>
    </dl>
  );
});

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </>
  );
}

function Next({ at }: { at: string }) {
  return (
    <span className="tabular-nums">
      {sentence(countdown(at, useNow()) ?? "due now")}, <ShortTime at={at} />
    </span>
  );
}

const ModelName = observer(function ModelName({
  configuration,
}: {
  configuration: AutomationDefinition["task"]["configuration"];
}) {
  const root = useStore(RootStore);
  const preset = root.settingsStore.modelPresets.presets.find(
    ({ id }) => id === configuration.preset?.id,
  );
  return preset?.name ?? (configuration.modelId || "Not chosen");
});

function Task({ definition, onEdit }: { definition: AutomationDefinition; onEdit(): void }) {
  const { prompt, attachments } = definition.task;
  return (
    <section aria-label="Automation task" className="grid justify-items-start gap-3">
      <p className="text-sm whitespace-pre-wrap select-text wrap-anywhere">{prompt}</p>
      {attachments.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {attachments.map((item) => ("name" in item ? item.name : "Annotations")).join(", ")}
        </p>
      )}
      <Button size="sm" variant="outline" onClick={onEdit}>
        Edit
      </Button>
    </section>
  );
}
