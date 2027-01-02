import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import { cakeMenuLabels } from "../../contracts/desktop/cake-menu";
import { openFromCakeMenu } from "../commands/cake-menu";
import { cn } from "../lib/utils";
import { useTouchLayout } from "../lib/phone-layout";
import { describeError } from "../lib/error-details";
import { sessionActivityWithInheritedWorking } from "../lib/session-activity";
import { useIntegrationIdentity } from "../lib/use-integration-identity";
import { Avatar } from "./ui/avatar";
import { IconButton } from "./ui/icon-button";
import {
  ArtifactIcon,
  CakeIcon,
  ClockIcon,
  FolderPlusIcon,
  GaugeIcon,
  LightningIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
} from "./ui/icons";
import { AddProjectDialog } from "./add-project-dialog";
import { ProjectSettingsDialog } from "./project-settings-dialog";
import { AttachSessionDialog } from "./attach-session-dialog";
import { BrowserSharingMenu } from "./browser-sharing-menu";
import { SortableItem } from "./ui/sortable-item";
import { NavigationRail } from "./ui/navigation-rail";
import { PhoneActionsButton } from "./ui/phone-actions-button";
import { NavigationRailSection } from "./ui/navigation-rail-section";
import { StatusDot } from "./ui/status-dot";
import {
  ProjectActionDialog,
  type ProjectAction,
  type ResolvedWorktreePreview,
} from "./project-action-dialog";
import { SessionSearchDialog } from "./session-search-dialog";
import { SessionActivityIndicator } from "./session-activity-indicator";

/**
 * Three visual levels: content rows (Cake Chat, projects) at full-strength text, quieter
 * grey actions, and compact utilities at the bottom. Only the selected row gains weight.
 */
const railRow = {
  content: "h-8 shrink-0 text-foreground aria-[current=page]:font-medium",
  action: "h-8 shrink-0",
  utility: "h-7 shrink-0",
  /** Holds a row and its touch actions; it has no box elsewhere. */
  withActions: "contents touch:relative touch:block touch:[&>button:first-child]:pr-11",
  actions: "absolute right-0 top-0 h-full",
} as const;

const CakeChatRailButton = observer(function CakeChatRailButton({
  onMenuOpenChange,
}: {
  onMenuOpenChange(open: boolean): void;
}) {
  const root = useStore(RootStore);
  const chat = root.cakeChatCollectionStore;
  const activity = chat.activity;
  const active =
    root.recentNavigationStore.target === undefined &&
    !root.workspaceProjectPath &&
    root.appShellStore.surface === "cake-chat";
  const showMenu = async (x: number, y: number) => {
    onMenuOpenChange(true);
    try {
      await chat.showContextMenu(x, y);
    } finally {
      onMenuOpenChange(false);
    }
  };
  return (
    <div className={railRow.withActions}>
      <IconButton
        tooltip="Cake Chat"
        label="Cake Chat"
        ariaLabel="Open Cake Chat"
        className={cn(railRow.content, active && "bg-sidebar-active text-foreground")}
        aria-current={active ? "page" : undefined}
        aria-keyshortcuts="Shift+F10"
        onClick={() => {
          root.appShellStore.recordConversationInteraction({
            kind: "cake-chat",
            sessionId: CAKE_CHAT_SESSION_ID,
          });
          root.workspaceNavigatorStore.showChatTab();
          void root.navigationStore.openGlobalChat();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          void showMenu(event.clientX, event.clientY);
        }}
        onKeyDown={(event) => {
          if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            void showMenu(rect.right, rect.top);
          }
        }}
      >
        <span className="relative grid size-8 place-items-center">
          <CakeIcon />
          <span className="absolute right-0 bottom-0" aria-label={activity ? undefined : "Idle"}>
            <SessionActivityIndicator activity={activity} />
          </span>
        </span>
      </IconButton>
      <PhoneActionsButton
        label="Actions for Cake Chat"
        className={railRow.actions}
        onOpen={(x, y) => void showMenu(x, y)}
      />
    </div>
  );
});

function sessionBadge(title: string) {
  const words = title.match(/[\p{L}\p{N}]+/gu) ?? [];
  const initials = words
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
  let hash = 0;
  for (const character of title) hash = (Math.imul(hash, 31) + character.codePointAt(0)!) | 0;
  return {
    initials: Array.from(initials).slice(0, 2).join("") || "•",
    color: `oklch(46% 0.12 ${(hash >>> 0) % 360})`,
  };
}

const RecentSessionButton = observer(function RecentSessionButton({
  sessionId,
  path,
  title,
  onMenuOpenChange,
}: {
  sessionId: string;
  path: string;
  title: string;
  onMenuOpenChange(open: boolean): void;
}) {
  const root = useStore(RootStore);
  const showMenu = async (x: number, y: number) => {
    onMenuOpenChange(true);
    try {
      await root.projectRailStore.showRecentSessionMenu(sessionId, x, y);
    } finally {
      onMenuOpenChange(false);
    }
  };
  const project = root.projectCatalogStore.nameForPath(path);
  const active =
    (root.recentNavigationStore.target ?? root.appShellStore.activeConversation?.sessionId) ===
    sessionId;
  const activity = sessionActivityWithInheritedWorking(
    root.sessionMetadataStore.sessionActivity(sessionId),
    root.conversationNavigatorStore.sessionWorking(sessionId),
  );
  const badge = sessionBadge(title);
  const integration = useIntegrationIdentity(
    root.sessionCatalogStore.integrations,
    root.sessionCatalogStore.integrationOf(sessionId),
  );
  return (
    <div className={railRow.withActions}>
      <IconButton
        label={title}
        tooltip={[title, project, integration?.name].filter(Boolean).join(", ")}
        ariaLabel={`Open ${title} in ${project}`}
        aria-description={integration && `Runs on ${integration.name}`}
        aria-current={active ? "page" : undefined}
        className={cn(
          "group/rail-session relative",
          railRow.content,
          active &&
            "bg-[color-mix(in_oklab,var(--sidebar-active),var(--foreground)_8%)] text-foreground before:pointer-events-none before:absolute before:inset-y-2 before:left-0 before:w-[2.5px] before:rounded-r-full before:bg-accent",
        )}
        aria-keyshortcuts="Shift+F10"
        onClick={() => {
          root.appShellStore.recordConversationInteraction({ kind: "project-session", sessionId });
          root.workspaceNavigatorStore.showChatTab();
          void root.navigationStore.openSession(sessionId);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          void showMenu(event.clientX, event.clientY);
        }}
        onKeyDown={(event) => {
          if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            void showMenu(rect.right, rect.top);
          }
        }}
      >
        <span className="relative grid size-8 place-items-center">
          <span
            aria-hidden="true"
            className={cn(
              "grid size-7 place-items-center rounded-[7px] pr-0.5 pb-0.5 text-xs font-semibold text-white transition-[opacity,filter] duration-150",
              active
                ? "opacity-100 saturate-100"
                : "opacity-[0.68] saturate-[0.72] group-hover/rail-session:opacity-100 group-hover/rail-session:saturate-100 group-focus-visible/rail-session:opacity-100 group-focus-visible/rail-session:saturate-100",
            )}
            style={{ backgroundColor: badge.color }}
          >
            {badge.initials}
          </span>
          <Avatar
            aria-hidden="true"
            kind="project"
            seed={project}
            customIcon={root.projectCatalogStore.find(path)?.settings?.icon}
            className="absolute -right-1 bottom-0 size-3.5 overflow-hidden rounded-[4px] bg-chassis ring-1 ring-chassis"
          />
          {activity && (
            <span className="absolute bottom-0 -left-0.5 grid rounded-full bg-chassis p-0.5">
              <SessionActivityIndicator activity={activity} />
            </span>
          )}
        </span>
      </IconButton>
      <PhoneActionsButton
        label={`Actions for ${title}`}
        className={railRow.actions}
        onOpen={(x, y) => void showMenu(x, y)}
      />
    </div>
  );
});
export const ProjectRail = observer(function ProjectRail({ autoHide }: { autoHide?: boolean }) {
  const root = useStore(RootStore);
  const projects = root.projectCatalogStore;
  const preferences = root.settingsStore.appearance.leftToolbar.preferences;
  const hide = autoHide ?? preferences.autoHide;
  const drawer = useTouchLayout();
  const [nativeMenuOpen, setNativeMenuOpen] = useState(false);
  useLayoutEffect(() => {
    root.projectRailStore.setRevealed(false);
    return () => root.projectRailStore.setRevealed(false);
  }, [root, hide, drawer, preferences.layout]);
  const [action, setAction] = useState<{ path: string; kind: ProjectAction }>();
  const [worktrees, setWorktrees] = useState<ResolvedWorktreePreview>();
  const worktreeCheck = useRef(0);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const projectMenu = async (path: string, x: number, y: number, recentSessionId?: string) => {
    setNativeMenuOpen(true);
    let selected;
    try {
      selected = await root.sidebarStore.showProjectContextMenu(
        path,
        x,
        y,
        recentSessionId !== undefined,
      );
    } finally {
      setNativeMenuOpen(false);
    }
    if (selected && drawer) root.projectRailStore.setRevealed(false);
    if (selected === "settings") root.projectSettingsStore.open(path);
    else if (selected === "remove-from-recents" && recentSessionId)
      root.appShellStore.removeRecent(recentSessionId);
    else if (selected === "remove-project" || selected === "delete-resolved-worktrees") {
      setActionError(undefined);
      setAction({ path, kind: selected });
      if (selected === "delete-resolved-worktrees") void checkWorktrees(path);
    }
  };
  const checkWorktrees = async (path: string) => {
    const check = ++worktreeCheck.current;
    setWorktrees(undefined);
    const name = (directory: string) =>
      root.sidebarStore.managedWorktree(directory)?.branch.replace(/^agent\//, "") ?? directory;
    try {
      const plan = await root.projectWorkbenchStore.inspectResolvedWorktrees(path);
      if (check !== worktreeCheck.current) return;
      setWorktrees({
        deleted: plan.workingDirectories.map(name),
        kept: plan.retained.map(({ workingDirectory, message }) => ({
          name: name(workingDirectory),
          reason: message,
        })),
      });
    } catch (error) {
      if (check === worktreeCheck.current) setActionError(describeError(error).message);
    }
  };
  const recents = root.projectRailStore.recents;
  const recentProjects = new Set(
    recents.flatMap((row) => (row.kind === "project" ? [row.path] : [])),
  );
  const stepped = root.recentNavigationStore.target;
  const highlighted = stepped ?? root.appShellStore.activeConversation?.sessionId;
  const highlightedRecent = recents.find((row) => row.sessionId === highlighted);
  const activeProject =
    highlightedRecent?.kind === "session"
      ? undefined
      : stepped
        ? highlightedRecent?.path
        : root.workspaceProjectPath;
  const addProject = () => void root.navigationStore.chooseProject();
  const runningProjects = new Set(
    projects.orderedProjectPaths.filter((path) =>
      root.conversationNavigatorStore.projectRunning(path),
    ),
  );
  const unreadProjects = new Set(
    projects.orderedProjectPaths.filter((path) =>
      root.conversationNavigatorStore.projectUnread(path),
    ),
  );
  const setOverlayRight = useCallback(
    (right: number) => root.projectRailStore.setOverlayRight(right),
    [root],
  );
  const setRevealed = useCallback(
    (revealed: boolean) => root.projectRailStore.setRevealed(revealed),
    [root],
  );
  const projectRow = (path: string, recentSessionId?: string) => (
    <SortableItem
      key={path}
      id={path}
      className="w-full shrink-0"
      onMove={(source, target, placement) => projects.move(source, target, placement)}
    >
      {(dragHandleProps) => (
        <div className={railRow.withActions}>
          <IconButton
            {...dragHandleProps}
            tooltip={projects.nameForPath(path)}
            label={projects.nameForPath(path)}
            ariaLabel={`Open Project Chat for ${projects.nameForPath(path)}`}
            className={cn(
              "group/rail-project relative",
              railRow.content,
              activeProject === path &&
                "bg-[color-mix(in_oklab,var(--sidebar-active),var(--foreground)_8%)] text-foreground hover:bg-[color-mix(in_oklab,var(--sidebar-active),var(--foreground)_8%)] before:pointer-events-none before:absolute before:inset-y-2 before:left-0 before:w-[2.5px] before:rounded-r-full before:bg-accent",
            )}
            aria-current={activeProject === path ? "page" : undefined}
            aria-keyshortcuts="Shift+F10"
            onClick={() => {
              const home = root.cakeChatCollectionStore.projectChat(path);
              if (home)
                root.appShellStore.recordConversationInteraction({
                  kind: "cake-chat",
                  sessionId: home.sessionId,
                });
              root.workspaceNavigatorStore.showChatTab();
              void root.navigationStore.openProjectChat(path);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              void projectMenu(path, event.clientX, event.clientY, recentSessionId);
            }}
            onKeyDown={(event) => {
              if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                void projectMenu(path, rect.right, rect.top, recentSessionId);
              }
            }}
          >
            <span className="relative grid size-8 place-items-center">
              <Avatar
                kind="project"
                className={cn(
                  "size-7 overflow-hidden rounded-[6px] transition-[opacity,filter] duration-150",
                  activeProject === path
                    ? "opacity-100 saturate-100"
                    : "opacity-[0.68] saturate-[0.72] group-hover/rail-project:opacity-100 group-hover/rail-project:saturate-100 group-focus-visible/rail-project:opacity-100 group-focus-visible/rail-project:saturate-100",
                )}
                seed={projects.nameForPath(path)}
                customIcon={projects.find(path)?.settings?.icon}
                title={projects.nameForPath(path)}
                aria-hidden="true"
              />
              {!runningProjects.has(path) && unreadProjects.has(path) && (
                <StatusDot
                  status="success"
                  size="sm"
                  role="img"
                  aria-hidden={false}
                  aria-label={`Unread sessions in ${projects.nameForPath(path)}`}
                  className="absolute bottom-0.5 left-0.5 ring-2 ring-chassis"
                />
              )}
              {runningProjects.has(path) && (
                <StatusDot
                  status="running"
                  size="sm"
                  role="img"
                  aria-hidden={false}
                  aria-label={`Work running in ${projects.nameForPath(path)}`}
                  className="absolute bottom-0.5 right-0.5 ring-2 ring-chassis"
                />
              )}
            </span>
          </IconButton>
          <PhoneActionsButton
            label={`Actions for ${projects.nameForPath(path)}`}
            className={railRow.actions}
            onOpen={(x, y) => void projectMenu(path, x, y, recentSessionId)}
          />
        </div>
      )}
    </SortableItem>
  );
  return (
    <>
      <NavigationRail
        label="Projects and global utilities"
        autoHide={hide}
        drawer={drawer}
        layout={drawer ? "full" : preferences.layout}
        retained={nativeMenuOpen}
        revealed={root.projectRailStore.revealed}
        onRevealChange={setRevealed}
        onOverlayRightChange={setOverlayRight}
        header={<CakeChatRailButton onMenuOpenChange={setNativeMenuOpen} />}
        actions={
          <>
            <IconButton
              tooltip="New session"
              label="New session"
              hotkey="new-session"
              className={railRow.action}
              onClick={() => root.newSessionStore.show()}
            >
              <PlusIcon size={18} />
            </IconButton>
            <IconButton
              tooltip="Search sessions"
              label="Search sessions"
              className={railRow.action}
              onClick={() => root.sidebarStore.sessionSearchStore.show()}
            >
              <SearchIcon size={18} />
            </IconButton>
          </>
        }
        listHeading={
          <>
            {recents.length > 0 && (
              <section aria-label="Recents" className="flex min-w-0 flex-col gap-0.5">
                <NavigationRailSection label="Recents" />
                <div className="flex min-w-0 flex-col gap-0.5 px-1">
                  {recents.map((row) =>
                    row.kind === "project" ? (
                      projectRow(row.path, row.sessionId)
                    ) : (
                      <RecentSessionButton
                        key={row.sessionId}
                        {...row}
                        onMenuOpenChange={setNativeMenuOpen}
                      />
                    ),
                  )}
                </div>
              </section>
            )}
            <NavigationRailSection
              label="Projects"
              action={{ label: "Add project", icon: <FolderPlusIcon />, onClick: addProject }}
            />
          </>
        }
        footer={
          <>
            <IconButton
              tooltip={cakeMenuLabels.artifacts}
              label={cakeMenuLabels.artifacts}
              className={cn(
                railRow.utility,
                root.appShellStore.surface === "artifact-library" &&
                  "bg-sidebar-active text-foreground",
              )}
              aria-current={root.appShellStore.surface === "artifact-library" ? "page" : undefined}
              data-cake-hint-key="a"
              onClick={() => openFromCakeMenu(root, "artifacts")}
            >
              <ArtifactIcon size={18} />
            </IconButton>
            <IconButton
              tooltip={cakeMenuLabels.automations}
              label={cakeMenuLabels.automations}
              className={railRow.utility}
              onClick={() => openFromCakeMenu(root, "automations")}
            >
              <LightningIcon size={18} />
            </IconButton>
            <IconButton
              tooltip={cakeMenuLabels["activity-history"]}
              label={cakeMenuLabels["activity-history"]}
              className={railRow.utility}
              onClick={() => openFromCakeMenu(root, "activity-history")}
            >
              <ClockIcon />
            </IconButton>
            <IconButton
              tooltip={cakeMenuLabels["plan-usage"]}
              label={cakeMenuLabels["plan-usage"]}
              className={railRow.utility}
              onClick={() => openFromCakeMenu(root, "plan-usage")}
            >
              <GaugeIcon size={18} />
            </IconButton>
            <IconButton
              tooltip={cakeMenuLabels.settings}
              label={cakeMenuLabels.settings}
              hotkey="open-settings"
              className={railRow.utility}
              onClick={() => openFromCakeMenu(root, "settings")}
            >
              <SettingsIcon size={18} />
            </IconButton>
            {!root.props.browserHost && !root.desktopConnection?.remote && (
              <div className="grid h-7 w-11 shrink-0 place-items-center">
                <BrowserSharingMenu rail />
              </div>
            )}
          </>
        }
      >
        <div className="flex w-full min-w-0 flex-col gap-0.5">
          {projects.orderedProjectPaths
            .filter((path) => !recentProjects.has(path))
            .map((path) => projectRow(path))}
        </div>
      </NavigationRail>
      <ProjectSettingsDialog store={root.projectSettingsStore} />
      <AttachSessionDialog store={root.projectSessionAttachStore} />
      <AddProjectDialog store={root.projectWorkbenchStore.projectOpenStore.setupStore} />
      <SessionSearchDialog
        sidebar={root.sidebarStore}
        sessionMetadata={root.sessionMetadataStore}
        projects={projects}
        appearance={root.settingsStore.appearance}
        onOpenSession={(sessionId) => {
          root.appShellStore.recordConversationInteraction({ kind: "project-session", sessionId });
          root.workspaceNavigatorStore.showChatTab();
          void root.navigationStore.openSession(sessionId);
        }}
      />
      {action && (
        <ProjectActionDialog
          action={action.kind}
          projectName={projects.nameForPath(action.path)}
          sessionCount={root.sidebarStore.projectSessionCount(action.path)}
          worktrees={worktrees}
          busy={busy}
          error={actionError}
          onCancel={() => setAction(undefined)}
          onRemove={(deleteSessions) => {
            setActionError(undefined);
            setBusy(true);
            void root.projectRemovalStore
              .remove(action.path, deleteSessions, "user")
              .then((removed) => {
                if (removed) setAction(undefined);
              })
              .catch((error: unknown) => setActionError(describeError(error).message))
              .finally(() => setBusy(false));
          }}
          onDeleteResolvedWorktrees={() => {
            setBusy(true);
            void root.projectWorkbenchStore
              .deleteResolvedWorktrees(action.path)
              .then(() => setAction(undefined))
              .finally(() => setBusy(false));
          }}
        />
      )}
    </>
  );
});
