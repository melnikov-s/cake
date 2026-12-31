import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { FilterBar } from "../ui/filter-bar";
import { Select } from "../ui/select";
import { PlusIcon } from "../ui/icons";
import { LoadingState } from "../ui/loading-state";
import { MetaList } from "../ui/meta-list";
import { ShortTime } from "../ui/short-time";
import type { AutomationSummary } from "../../models/AutomationSummary";
import { describeHold, describeWaitsFor } from "../../../utils/trigger-text";
import { countdown, describeCheck, sentence } from "../../lib/waiting-message";
import { useNow } from "../../hooks/use-now";
import { CheckFacts, ScheduledRows } from "../scheduled-prompts";
import { meaningfulSessionTitle } from "../../lib/session-source-label";
import { cn } from "../../lib/utils";
import {
  AutomationRunningStatus,
  AutomationStateStatus,
  rowActionClassName,
  rowClassName,
  rowHoverClassName,
} from "./automation-status";

const lifecycleFilters = [
  { id: "active", label: "Active" },
  { id: "paused", label: "Paused" },
  { id: "suspended", label: "Suspended" },
  { id: "archived", label: "Archived" },
] as const;

export const AutomationOverview = observer(function AutomationOverview() {
  const root = useStore(RootStore);
  const hub = root.automationsStore;
  const projects = root.projectCatalogStore.projects;
  const running = hub.runningAutomationCount;
  return (
    <section
      className="h-full min-h-0 overflow-auto px-8 py-5 pb-safe-5"
      aria-label="Automation overview"
    >
      {/* The title bar shows the name. */}
      <h1 className="sr-only">Automations</h1>
      <header className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <FilterBar
          label="Filter automations"
          items={[
            { id: "all", label: "All" },
            { id: "running", label: "Running", count: running || undefined },
            ...lifecycleFilters,
          ]}
          value={hub.runningOnly ? "running" : (hub.state ?? "all")}
          onValueChange={(filter) => {
            if (filter === "running") hub.showRunning();
            else hub.setState(filter === "all" ? undefined : filter);
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Select
            size="sm"
            className="w-40"
            aria-label="Filter by project"
            value={
              hub.project?._tag === "Project"
                ? hub.project.projectPath
                : hub.project?._tag === "Global"
                  ? "global"
                  : "all"
            }
            onChange={(event) =>
              hub.setProject(
                event.currentTarget.value === "all"
                  ? undefined
                  : event.currentTarget.value === "global"
                    ? { _tag: "Global" }
                    : { _tag: "Project", projectPath: event.currentTarget.value },
              )
            }
          >
            <option value="all">All projects</option>
            <option value="global">Global</option>
            {projects.map((project) => (
              <option key={project.path} value={project.path}>
                {project.name}
              </option>
            ))}
          </Select>
          <Button size="sm" variant="outline" onClick={() => void hub.showGlobalHistory()}>
            History
          </Button>
          <Button
            size="sm"
            className="gap-1.5"
            onClick={() => root.navigationStore.createAutomation()}
          >
            <PlusIcon />
            New automation
          </Button>
        </div>
      </header>
      {!hub.catalog.loaded ? (
        <LoadingState label="Loading automations" />
      ) : hub.filtered.length === 0 ? (
        <p className="py-8 text-sm text-muted-foreground">
          {hub.catalog.automations.length ? "No matching automations." : "No automations yet."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table
            className="w-full min-w-[600px] text-left text-xs phone:min-w-0"
            aria-label="Automations"
          >
            <thead className="text-muted-foreground">
              <tr>
                {["Automation", "Project", "Next run", "Status"].map((label) => (
                  <th
                    key={label}
                    className={cn(
                      "border-b border-border/65 py-2 pr-6 font-normal phone:pr-3",
                      label === "Project" && "phone:hidden",
                    )}
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {hub.filtered.map((item) => (
                <tr key={item.id} className={cn(rowClassName, rowHoverClassName)}>
                  <td className="w-1/2 py-3 pr-6 phone:pr-3">
                    <button
                      type="button"
                      className={rowActionClassName}
                      onClick={() => {
                        if (item.id) void root.navigationStore.editAutomation(item.id);
                      }}
                    >
                      {item.name}
                    </button>
                    <p className="hidden text-muted-foreground phone:block">
                      {contextName(root, item)}
                    </p>
                    {item.state._tag === "suspended" && (
                      <p className="mt-0.5 text-muted-foreground">{item.state.reason}</p>
                    )}
                  </td>
                  <td className="pr-6 text-muted-foreground phone:hidden">
                    {contextName(root, item)}
                  </td>
                  <td className="py-3 pr-6 text-muted-foreground phone:pr-3">
                    {item.waitsFor ? (
                      <WaitsFor waitsFor={item.waitsFor} active={item.state._tag === "active"} />
                    ) : (
                      // One that is paused keeps its old time.
                      item.state._tag === "active" &&
                      item.nextScheduledAt && <NextRun at={item.nextScheduledAt} />
                    )}
                  </td>
                  <td>
                    <MetaList
                      className="gap-x-4 text-muted-foreground"
                      items={[
                        <AutomationStateStatus key="state" state={item.state} />,
                        item.activity.runningSessions > 0 && (
                          <AutomationRunningStatus count={item.activity.runningSessions} />
                        ),
                        item.activity.queuedOccurrences > 0 &&
                          `${item.activity.queuedOccurrences} queued`,
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <WaitingInChats />
    </section>
  );
});

function contextName(root: RootStore, { context }: AutomationSummary) {
  return context._tag === "Global"
    ? "Global"
    : root.projectCatalogStore.nameForPath(context.projectPath);
}

function NextRun({ at }: { at: string }) {
  const now = useNow();
  return (
    <MetaList
      className="tabular-nums"
      items={[sentence(countdown(at, now) ?? "due now"), <ShortTime key="at" at={at} />]}
    />
  );
}

type Waits = NonNullable<AutomationSummary["waitsFor"]>;

function WaitsFor({ waitsFor, active }: { waitsFor: Waits; active: boolean }) {
  const condition = waitsFor._tag === "Condition" ? waitsFor : undefined;
  return (
    <span className="grid max-w-xs">
      <span>{sentence(describeWaitsFor(waitsFor))}</span>
      {condition?.state.hold && <span>{describeHold(condition.state.hold)}</span>}
      {condition?.condition._tag === "Check" && <CheckRuns waits={condition} active={active} />}
    </span>
  );
}

function CheckRuns({
  waits,
  active,
}: {
  waits: Extract<Waits, { _tag: "Condition" }>;
  active: boolean;
}) {
  const check = describeCheck(waits, { now: useNow(), active });
  return check && <CheckFacts check={check} />;
}

function chatName(root: RootStore, sessionId: string) {
  const chat = root.cakeChatCatalogModel.sessions.find((item) => item.sessionId === sessionId);
  // Names of other projects' sessions load once the page is open.
  if (!chat)
    return (
      meaningfulSessionTitle(root.sessionMetadataStore.sessionTitle(sessionId), sessionId) ??
      "Session"
    );
  return chat.projectPath
    ? `${root.projectCatalogStore.nameForPath(chat.projectPath)} / Project Chat`
    : "Cake Chat";
}

/** Messages and model changes that wait in any chat, so that all of it is in one place. */
const WaitingInChats = observer(function WaitingInChats() {
  const root = useStore(RootStore);
  const store = root.automationsStore.waiting;
  if (store.messages.length === 0) return null;
  return (
    <section className="mt-8 grid grid-cols-1 gap-2" aria-label="Waiting in chats">
      <h2 className="text-xs font-medium">Waiting in chats</h2>
      <div role="list" className="grid grid-cols-1 gap-1">
        <ScheduledRows
          store={store}
          chat={({ targetSessionId }) => (
            <Button
              variant="link"
              size="inline"
              className="min-w-0 shrink truncate font-normal text-inherit"
              onClick={() => void root.navigationStore.openSession(targetSessionId)}
            >
              {chatName(root, targetSessionId)}
            </Button>
          )}
        />
      </div>
    </section>
  );
});
