import { useLayoutEffect, useRef } from "react";
import { observer, useStore } from "r-state-tree/react";
import { useListPlace } from "../../hooks/use-list-place";
import { RootStore } from "../../stores/RootStore";
import { automationGroupLabels, type AutomationEntry } from "../../lib/automation-groups";
import { contextProjectPath } from "../../../contracts/automations/automation-data";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { DisclosureTrigger } from "../ui/disclosure-trigger";
import { IconButton } from "../ui/icon-button";
import { IconSizeProvider } from "../ui/icon-size";
import { CakeIcon, ClockIcon, PlusIcon } from "../ui/icons";
import { LoadingState } from "../ui/loading-state";
import { SearchInput } from "../ui/search-input";
import { AutomationArchiveDialog } from "./automation-archive-dialog";
import { AutomationDetail } from "./automation-detail";
import { AutomationGroupHeading } from "./automation-group-heading";
import { AutomationHistoryPanel } from "./automation-history-panel";
import { AutomationIndicator, AutomationRowStatus } from "./automation-row-status";
import { rowActionClassName } from "./automation-status";
import { WaitingInChats } from "./waiting-in-chats";

const example = "Every Friday at six, update the dependencies and show me the result.";

/** The Automations tab: the list, one automation, or the runs of everything in the list. */
export const AutomationsPanel = observer(function AutomationsPanel() {
  const { automationsStore: store, workspaceNavigatorStore } = useStore(RootStore);
  const { projectPath } = workspaceNavigatorStore;
  return (
    <>
      {store.opened ? (
        <AutomationDetail key={store.opened.automation.id} entry={store.opened} />
      ) : store.showingHistory ? (
        <AutomationHistoryPanel />
      ) : (
        <AutomationList key={projectPath ?? ""} />
      )}
      <AutomationArchiveDialog store={store} />
    </>
  );
});

const AutomationList = observer(function AutomationList() {
  const root = useStore(RootStore);
  const { automationsStore: store, navigationStore: navigation } = root;
  const { projectPath } = root.workspaceNavigatorStore;
  const { catalog, archived } = store;
  const error = store.error ?? store.waiting.error ?? catalog.observationError;
  const sections = projectPath === undefined ? <ProjectSections /> : <GroupSections />;
  const searching = store.query.trim() !== "";
  const place = useListPlace(`automations:${projectPath ?? ""}`);
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (place.initial && scroller.current) scroller.current.scrollTop = place.initial.offset;
  }, [place.initial]);
  return (
    <>
      <div className="flex items-center gap-1 px-3.5 pt-3 pb-2">
        <SearchInput
          label="Search automations"
          placeholder="Search automations"
          value={store.query}
          onValueChange={(query) => store.setQuery(query)}
          className="min-w-0 flex-1 [&_svg]:size-3"
          inputClassName="h-[31px] rounded-[9px] border-hairline-subtle bg-recessed shadow-none focus-visible:border-accent/35 focus-visible:ring-accent/15"
        />
        <IconButton tooltip="Run history" onClick={() => store.showHistory()}>
          <ClockIcon />
        </IconButton>
        <IconButton
          tooltip="New automation"
          onClick={() =>
            navigation.createAutomation(
              projectPath === undefined ? { _tag: "Global" } : { _tag: "Project", projectPath },
            )
          }
        >
          <PlusIcon />
        </IconButton>
      </div>
      <div
        ref={scroller}
        role="region"
        aria-label="Automations"
        onScroll={({ currentTarget }) =>
          place.remember(() => ({ offset: currentTarget.scrollTop }))
        }
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 pb-safe-4"
      >
        {error && (
          <Callout variant="error" role="alert">
            {error}
          </Callout>
        )}
        {!catalog.loaded ? (
          !catalog.observationError && <LoadingState label="Loading automations" />
        ) : store.entries.length === 0 ? (
          <NoAutomations projectPath={projectPath} />
        ) : (
          <>
            {sections}
            {searching && store.groups.length === 0 && archived.length === 0 && (
              <p className="py-2 text-sm text-muted-foreground">No matching automations.</p>
            )}
            {archived.length > 0 && (
              <section aria-label={automationGroupLabels.archived}>
                <DisclosureTrigger
                  className="min-h-7 text-muted-foreground"
                  title={automationGroupLabels.archived}
                  badge={
                    <span className="font-normal tabular-nums opacity-70">{archived.length}</span>
                  }
                  chevronPosition="inline"
                  open={store.showingArchived || searching}
                  onClick={() => store.toggleArchived()}
                />
                {(store.showingArchived || searching) && <Rows entries={archived} />}
              </section>
            )}
          </>
        )}
        <WaitingInChats />
      </div>
    </>
  );
});

const GroupSections = observer(function GroupSections() {
  const { automationsStore: store } = useStore(RootStore);
  return store.groups.map(({ group, items }) => (
    <section key={group} aria-label={automationGroupLabels[group]}>
      <AutomationGroupHeading label={automationGroupLabels[group]} count={items.length} />
      <Rows entries={items} />
    </section>
  ));
});

/** Cake Chat's tab. A removed project keeps its automations, so they are listed too. */
const ProjectSections = observer(function ProjectSections() {
  const root = useStore(RootStore);
  const { automationsStore: store, projectCatalogStore: catalog } = root;
  const paths = new Set<string | undefined>([
    ...catalog.projects.map(({ path }) => path),
    ...store.entries.flatMap(({ automation }) => contextProjectPath(automation.context) ?? []),
    undefined,
  ]);
  return [...paths].map((path) => {
    const entries = store.entriesOf(path);
    if (entries.length === 0) return null;
    const name = path === undefined ? "No project" : catalog.nameForPath(path);
    return (
      <section key={path ?? "none"} aria-label={name}>
        <AutomationGroupHeading
          label={name}
          count={entries.length}
          icon={
            path === undefined ? (
              <IconSizeProvider size="navigation">
                <CakeIcon />
              </IconSizeProvider>
            ) : (
              <Avatar
                kind="project"
                seed={name}
                customIcon={catalog.find(path)?.settings?.icon}
                className="size-[18px]"
                aria-hidden="true"
              />
            )
          }
        />
        <Rows entries={entries} />
      </section>
    );
  });
});

const Rows = observer(function Rows({ entries }: { entries: readonly AutomationEntry[] }) {
  const { automationsStore: store } = useStore(RootStore);
  return (
    <ul className="grid grid-cols-1">
      {entries.map((entry) => (
        <li
          key={entry.automation.id}
          className="relative -mx-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-foreground/[0.035]"
        >
          <span className="pt-0.5">
            <AutomationIndicator group={entry.group} />
          </span>
          <div className="grid min-w-0 gap-0.5">
            <button
              type="button"
              className={`${rowActionClassName} text-sm leading-5 wrap-anywhere after:rounded-lg`}
              onClick={() => {
                if (entry.automation.id) store.select(entry.automation.id);
              }}
            >
              {entry.automation.name}
            </button>
            <AutomationRowStatus entry={entry} />
          </div>
        </li>
      ))}
    </ul>
  );
});

function NoAutomations({ projectPath }: { projectPath: string | undefined }) {
  const { navigationStore: navigation } = useStore(RootStore);
  return (
    <div className="grid justify-items-start gap-2 py-4 text-sm">
      <p>No automations yet.</p>
      <p className="text-muted-foreground">Ask in the chat, for example:</p>
      <Button
        variant="outline"
        className="h-auto justify-start px-3 py-2 text-left text-sm font-normal whitespace-normal"
        onClick={() => void navigation.draftInChat(projectPath ?? null, example)}
      >
        {example}
      </Button>
    </div>
  );
}
