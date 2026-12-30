import { useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { observer, useStore } from "r-state-tree/react";
import { WorkspaceTabStrip, type WorkspaceTab } from "./workspace-tab-strip";
import { RootStore } from "../stores/RootStore";
import { WorkspaceNavigatorContent } from "./workspace-navigator-content";
import { projectSessionListLabel } from "./conversation-navigator";
import { ActivityCount } from "./ui/activity-count";
import { CountBadge } from "./ui/count-badge";
import { ChatIcon, SessionsIcon, TodoIcon, UserIcon } from "./ui/icons";
import { cn } from "../lib/utils";

/** One mutually-exclusive source-list accessory, independent of the focused work surface. */
export const WorkspaceNavigator = observer(function WorkspaceNavigator({
  companionChat,
  className,
  ref,
}: {
  companionChat?: ReactNode;
  className?: string;
  ref?: Ref<HTMLElement>;
}) {
  const root = useStore(RootStore);
  const navigator = root.workspaceNavigatorStore;
  const companion = companionChat !== undefined;
  const activeTab = navigator.showingWidget
    ? undefined
    : companion
      ? navigator.companionTab
      : navigator.mode;
  const chatActive = activeTab === "chat";
  const todoCount = navigator.todos?.paneOpenCount ?? 0;
  const sessions = root.conversationNavigatorStore;
  const { projectPath } = navigator;
  const projectLabel = projectSessionListLabel(projectPath);
  const { running, unread, total } = sessions.summaryCounts(projectPath);
  const activity = `${running} running, ${unread} unread`;
  const myTotal = sessions.mySessionsTotal;
  const myLabel = `My Sessions, ${myTotal} total across all projects`;
  const commandVisible =
    !companion &&
    Boolean(root.projectWorkbenchStore.commandPaneStore.pane) &&
    !root.appShellStore.applicationSurface;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const focusedRef = useRef<Element | null>(null);
  // Focus held by My Sessions, or its tab, moves to the selected tab when both disappear.
  // Removing a focused element does not report a blur, so it is still recorded here.
  useLayoutEffect(() => {
    if (navigator.hasMySessions || !focusedRef.current || focusedRef.current.isConnected) return;
    focusedRef.current = null;
    if (document.activeElement !== document.body) return;
    const strip = surfaceRef.current?.querySelector('[data-slot="workspace-tab-strip"]');
    const tab =
      strip?.querySelector<HTMLElement>('button[aria-pressed="true"]') ??
      strip?.querySelector<HTMLElement>("button");
    tab?.focus({ preventScroll: true });
  }, [navigator.hasMySessions]);
  const todosActive = activeTab === "todos";
  const tabs: WorkspaceTab[] = [
    {
      id: "todos",
      label: "To-dos",
      icon: <TodoIcon />,
      active: todosActive,
      onSelect: () => navigator.show("todos"),
      ariaLabel: root.listsLoading ? "To-dos" : `To-dos ${todoCount}`,
      title: root.listsLoading ? "To-dos" : `To-dos, ${todoCount} open`,
      counts: root.listsLoading ? undefined : (
        <span
          className={cn("tabular-nums", todosActive ? "text-accent/85" : "text-muted-foreground")}
        >
          {todoCount}
        </span>
      ),
      badges: root.listsLoading ? undefined : (
        <CountBadge count={todoCount} tone={todosActive ? "accent" : "neutral"} />
      ),
    },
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
  if (navigator.hasMySessions) {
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
  }
  if (companion) {
    tabs.unshift({
      id: "chat",
      label: "Chat",
      icon: <ChatIcon />,
      active: chatActive,
      onSelect: () => navigator.showChat(),
    });
  }
  return (
    <aside
      ref={ref}
      id={companion ? "workspace-companion" : "workspace-navigator"}
      data-slot={companion ? "workspace-companion" : "workspace-navigator"}
      data-popover-boundary={companion || undefined}
      aria-label={companion ? "Current conversation companion" : "Workspace"}
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-col bg-chassis",
        !companion && "pb-2 pl-1 narrow:p-0",
        !companion && (commandVisible ? "pr-1" : "pr-2 narrow:pr-0"),
        className,
      )}
    >
      <div
        ref={surfaceRef}
        onFocusCapture={(event) => {
          focusedRef.current = event.target;
        }}
        onBlurCapture={() => {
          focusedRef.current = null;
        }}
        data-slot="workspace-navigator-surface"
        className={cn(
          "safe-x @container flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-[10px] border border-hairline bg-inspector text-sidebar-foreground shadow-[inset_0_1px_0_var(--surface-rim),var(--pane-shadow)] narrow:rounded-none narrow:border-0 narrow:shadow-none",
          !chatActive && "select-none",
        )}
      >
        <header className="flex h-11 phone:h-13 phone:px-2 shrink-0 items-center border-b border-hairline-subtle px-3.5 select-none @max-[360px]:px-1.5">
          <WorkspaceTabStrip
            label={companion ? "Companion content" : "Workspace content"}
            tabs={tabs}
          />
        </header>
        {companion && (
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col bg-background text-foreground",
              !chatActive && "hidden",
            )}
          >
            {companionChat}
          </div>
        )}
        {!chatActive && <WorkspaceNavigatorContent />}
      </div>
    </aside>
  );
});
