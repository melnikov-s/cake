import type { WorkspaceNavigatorMode } from "../../contracts/application/workspace-navigator-mode";
import { cn } from "../lib/utils";
import type { RootStore } from "../stores/RootStore";
import { automationTab } from "./automations/automation-tab";
import { projectSessionListLabel } from "./conversation-navigator";
import { ActivityCount } from "./ui/activity-count";
import { CountBadge } from "./ui/count-badge";
import { SessionsIcon, TodoIcon, UserIcon } from "./ui/icons";
import { StatusDot } from "./ui/status-dot";
import type { WorkspaceTab } from "./workspace-tab-strip";

/**
 * The Workspace's lists, for the strip of its panel and for the top bar that has them as tabs.
 * Read it in an observed render. `attention` also marks to-dos that need the user, for a bar that
 * is the only sign of them while another tab is shown.
 */
export function workspaceListTabs(
  root: RootStore,
  activeTab: WorkspaceNavigatorMode | undefined,
  attention = false,
): WorkspaceTab[] {
  const navigator = root.workspaceNavigatorStore;
  const sessions = root.conversationNavigatorStore;
  const todoCount = navigator.todos?.paneOpenCount ?? 0;
  const needsYou =
    attention && !root.listsLoading ? (navigator.todos?.filterCounts.needsMe ?? 0) : 0;
  const { projectPath } = navigator;
  const projectLabel = projectSessionListLabel(projectPath);
  const { running, unread, total } = sessions.summaryCounts(projectPath);
  const activity = `${running} running, ${unread} unread`;
  const myTotal = sessions.mySessionsTotal;
  const myLabel = `My Sessions, ${myTotal} total across all projects`;
  const todosActive = activeTab === "todos";
  const needsYouText = needsYou ? `, ${needsYou} ${needsYou === 1 ? "needs" : "need"} you` : "";
  const needsYouDot = needsYou > 0 && <StatusDot status="attention" />;
  const tabs: WorkspaceTab[] = [
    {
      id: "todos",
      label: "To-dos",
      icon: <TodoIcon />,
      active: todosActive,
      onSelect: () => navigator.show("todos"),
      ariaLabel: root.listsLoading ? "To-dos" : `To-dos ${todoCount}${needsYouText}`,
      title: root.listsLoading ? "To-dos" : `To-dos, ${todoCount} open${needsYouText}`,
      counts: root.listsLoading ? undefined : (
        <>
          <span
            className={cn("tabular-nums", todosActive ? "text-accent/85" : "text-muted-foreground")}
          >
            {todoCount}
          </span>
          {needsYouDot}
        </>
      ),
      badges: root.listsLoading ? undefined : (
        <CountBadge
          count={todoCount}
          tone={needsYou ? "attention" : todosActive ? "accent" : "neutral"}
        />
      ),
    },
    automationTab(root, activeTab === "automations"),
    {
      id: "sessions",
      label: projectLabel,
      icon: <SessionsIcon />,
      active: activeTab === "sessions",
      onSelect: () => navigator.show("sessions"),
      ariaLabel: `${projectLabel}, ${activity}`,
      title: `${activity}, ${total} total in ${projectPath !== undefined ? "this project" : "all projects"}`,
      counts:
        running > 0 || unread > 0 ? (
          <span className="inline-flex items-center gap-1.5">
            <ActivityCount count={running} />
            <ActivityCount kind="unread" count={unread} />
          </span>
        ) : undefined,
      badges: (
        <>
          <ActivityCount compact count={running} />
          <ActivityCount compact kind="unread" count={unread} />
        </>
      ),
    },
  ];
  if (navigator.hasMySessions)
    tabs.push({
      id: "my-sessions",
      label: "My Sessions",
      icon: <UserIcon />,
      active: activeTab === "my-sessions",
      onSelect: () => navigator.show("my-sessions"),
      ariaLabel: myLabel,
      title: myLabel,
      counts: (
        <span className="tabular-nums" aria-hidden="true">
          {myTotal}
        </span>
      ),
      badges: <CountBadge count={myTotal} aria-hidden="true" />,
    });
  return tabs;
}
