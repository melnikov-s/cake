import { observer, useStore } from "r-state-tree/react";
import { tutorAccessory } from "./tutor/tutor-accessory";
import { WorkspaceTabStrip, type WorkspaceTab } from "./workspace-tab-strip";
import { RootStore } from "../stores/RootStore";
import { WorkspaceNavigatorContent } from "./workspace-navigator-content";
import { ActivityCount } from "./ui/activity-count";
import { CountBadge } from "./ui/count-badge";
import { SessionsIcon, TodoIcon } from "./ui/icons";
import { cn } from "../lib/utils";

/** One mutually-exclusive source-list accessory, independent of the focused work surface. */
export const WorkspaceNavigator = observer(function WorkspaceNavigator() {
  const root = useStore(RootStore);
  const tutorMode = root.appShellStore.surface === "tutor";
  const { tabs, content } = tutorMode
    ? tutorAccessory(root.tutorStore)
    : { tabs: workspaceTabs(root), content: <WorkspaceNavigatorContent /> };
  const commandVisible =
    Boolean(root.projectWorkbenchStore.commandPaneStore.pane) &&
    !root.appShellStore.applicationSurface;
  return (
    <aside
      id="workspace-navigator"
      data-slot="workspace-navigator"
      aria-label="Workspace"
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-col bg-chassis pb-2 pl-1 select-none max-[700px]:p-0",
        commandVisible ? "pr-1" : "pr-2",
      )}
    >
      <div
        data-slot="workspace-navigator-surface"
        className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-[10px] border border-hairline bg-inspector text-sidebar-foreground shadow-[inset_0_1px_0_var(--surface-rim),var(--pane-shadow)] max-[700px]:rounded-none max-[700px]:border-0 max-[700px]:shadow-none"
      >
        <header className="@container flex h-11 shrink-0 items-center border-b border-hairline-subtle px-3.5">
          <WorkspaceTabStrip
            key={tutorMode ? "tutor" : "workspace"}
            label={tutorMode ? "Tutor content" : "Workspace content"}
            tabs={tabs}
            showWidgets={!tutorMode}
          />
        </header>
        {content}
      </div>
    </aside>
  );
});

function workspaceTabs(root: RootStore): WorkspaceTab[] {
  const navigator = root.workspaceNavigatorStore;
  const todoCount = navigator.todos?.paneOpenCount ?? 0;
  const sessions = root.conversationNavigatorStore.summaryCounts();
  const todosActive = !navigator.showingWidget && navigator.mode === "todos";
  const sessionsActive = !navigator.showingWidget && navigator.mode === "sessions";
  return [
    {
      id: "todos",
      label: "To-dos",
      icon: <TodoIcon />,
      active: todosActive,
      onSelect: () => navigator.show("todos"),
      ariaLabel: `To-dos ${todoCount}`,
      title: `To-dos · ${todoCount} open`,
      counts: (
        <span
          className={cn("tabular-nums", todosActive ? "text-accent/85" : "text-muted-foreground")}
        >
          {todoCount}
        </span>
      ),
      badges: <CountBadge count={todoCount} tone={todosActive ? "accent" : "neutral"} />,
    },
    {
      id: "sessions",
      label: "Sessions",
      icon: <SessionsIcon />,
      active: sessionsActive,
      onSelect: () => navigator.show("sessions"),
      ariaLabel: `Sessions · ${sessions.running} running · ${sessions.unread} unread`,
      title: `${sessions.running} running · ${sessions.unread} unread · ${sessions.total} total in all projects`,
      counts:
        sessions.running > 0 || sessions.unread > 0 ? (
          <span className="inline-flex items-center gap-1.5">
            <ActivityCount count={sessions.running} />
            <ActivityCount kind="unread" count={sessions.unread} />
          </span>
        ) : undefined,
      badges: (
        <>
          <ActivityCount compact count={sessions.running} />
          <ActivityCount compact kind="unread" count={sessions.unread} />
        </>
      ),
    },
  ];
}
