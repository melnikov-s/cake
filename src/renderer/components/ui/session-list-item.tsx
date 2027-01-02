import {
  useEffect,
  useRef,
  type DragEventHandler,
  type MouseEvent,
  type MouseEventHandler,
  type ReactNode,
} from "react";
import { observer } from "r-state-tree/react";
import type { ProjectIcon, SessionLabel } from "../../../contracts/application/application-data";
import type { IntegrationIdentity } from "../../../contracts/integrations/icons";
import type { WorktreeCatalogEntry } from "../../../contracts/worktrees/managed-worktree-data";
import {
  isActiveSessionActivity,
  isBackgroundActivity,
  type SessionActivity,
} from "../../lib/session-activity";
import { sessionHoldReason, type SessionWait } from "../../lib/session-wait";
import { useTouchLayout } from "../../lib/phone-layout";
import { cn } from "../../lib/utils";
import { SessionPurposeIndicator } from "./session-purpose-indicator";
import type { BackgroundJob } from "../../../contracts/conversations/background-work";
import type { SessionPurpose } from "../../../contracts/project-sessions/session-purpose";
import { SessionActivityIndicator, sessionActivityLabel } from "../session-activity-indicator";
import { WorktreeStatusIcon } from "../worktree-status-icon";
import { Avatar, type AvatarProps } from "./avatar";
import { AvatarLabelPicker } from "./avatar-label-picker";
import { BackgroundJobReason } from "./background-job-reason";
import { DepthRails } from "./depth-rails";
import { FastTrackIndicator } from "./fast-track-indicator";
import { IconButton } from "./icon-button";
import { CakeIcon, ChevronIcon, ResolveIcon, RestoreIcon } from "./icons";
import { IntegrationIcon } from "./integration-icon";
import { LabelSwatch } from "./label-swatch";
import { associationHighlightClassName, NavItem, type NavItemProps } from "./nav-item";
import { SessionActivityTime } from "./session-activity-time";
import { MergeQueueIndicator, SessionWaitStatus } from "./session-wait-status";
import { ContributionStatsText } from "./contribution-stats";
import { TooltipBubble, useTooltip } from "./tooltip";

export interface SessionListItemProps {
  session: {
    sessionId: string;
    purpose?: SessionPurpose;
    title: string;
    modifiedAt: string;
    workingStartedAt?: number;
    worktreeName?: string;
    familyParentSessionId?: string;
    familyChildSessionIds?: readonly string[];
    familyDepth?: number;
  };
  managedWorktree?: Pick<
    WorktreeCatalogEntry,
    "branch" | "baseBranch" | "defaultBranch" | "parentWorktreePath" | "state" | "contributionStats"
  >;
  selected: boolean;
  /** Makes the row a drag source. Renaming stops it, so that a drag can select the name's text. */
  onDragStart?: DragEventHandler<HTMLDivElement>;
  /** Scroll the row into view when it becomes (or mounts) selected; navigation lists opt in. */
  revealWhenSelected?: boolean;
  /** What the session runs on. Pi sessions have none, so an icon always means an integration. */
  integration?: IntegrationIdentity;
  integrationUnavailable?: boolean;
  handoff?: {
    hasOlder: boolean;
    previousIndex?: number;
    showCurrent: boolean;
    integration?: string;
  };
  /** Its finished work skips the merge queue. */
  fastTrack?: boolean;
  /** Advisory to-do association; never replaces actual selection. */
  associated?: boolean;
  resolved: boolean;
  activity?: SessionActivity;
  /** What a session in the background goes on with. Shown instead of the time. */
  backgroundJobs?: readonly BackgroundJob[];
  /** Effective activity comes from descendants, not the parent's own work. */
  childrenWorking?: boolean;
  activityTime: string;
  /** Shown instead of the time. */
  wait?: SessionWait;
  /** What the session is at, in a few words. Shown instead of the time, but a wait comes first. */
  task?: string;
  /** Recursive navigation keeps an idle status track even without actions. */
  showIdleStatus?: boolean;
  labels: readonly SessionLabel[];
  avatarSeed: string;
  avatarsEnabled: boolean;
  charactersEnabled?: boolean;
  source?:
    | {
        kind: "project";
        name: string;
        avatarSeed: string;
        customIcon?: ProjectIcon;
        showAvatar: boolean;
        placement?: "title";
      }
    | { kind: "cake-chat"; name: string };
  focusMode?: boolean;
  familyCollapsed?: boolean;
  labelIds?: readonly string[];
  availableLabels?: readonly SessionLabel[];
  renameInput?: ReactNode;
  /** Listbox option semantics for session pickers; navigation remains the default. */
  actionProps?: NavItemProps["actionProps"];
  onOpen(sessionId: string): void;
  onToggleFamily?(sessionId: string): void;
  onSetLabels?(sessionId: string, labelIds: readonly string[]): void;
  onResolve?(sessionId: string, resolved: boolean): void;
  onContextMenu?: MouseEventHandler<HTMLDivElement>;
  /** The context menu's button on phones, where it also replaces the hover-revealed Resolve. */
  phoneActions?: ReactNode;
}

/** Read-only avatar or compact swatch; hover adds no tab stop to the row. */
function SessionLabelIndicator({
  avatar,
  labels,
  resolved,
  isFamilyParent,
}: {
  avatar?: Pick<AvatarProps, "seed" | "variant" | "interaction">;
  labels: readonly SessionLabel[];
  resolved: boolean;
  isFamilyParent: boolean;
}) {
  const primary = labels[0];
  const names = labels.map((label) => label.name).join(", ");
  const tooltip = avatar && resolved ? undefined : names || undefined;
  const fallback = resolved ? "Resolved session" : "No labels";
  const { anchor, show, hide } = useTooltip(Boolean(tooltip));
  const indicatorProps = {
    role: "img",
    "aria-label": tooltip ? `Labels: ${tooltip}` : fallback,
    onMouseEnter: (event: MouseEvent<HTMLSpanElement>) => show(event.currentTarget),
    onMouseLeave: hide,
  };

  return (
    <>
      {avatar ? (
        <Avatar
          {...avatar}
          {...indicatorProps}
          kind="session"
          className="col-start-2 row-start-1"
          resolved={resolved}
          labelColors={labels.map((label) => label.color)}
          data-tooltip={tooltip ? undefined : fallback}
        />
      ) : (
        primary && (
          <LabelSwatch
            {...indicatorProps}
            color={primary.color}
            className={isFamilyParent ? "absolute -left-2" : undefined}
          />
        )
      )}
      {tooltip && anchor && <TooltipBubble label={tooltip} anchor={anchor} wrap />}
    </>
  );
}

/** Authoritative session-row presentation, shared by navigation and destination pickers. */
export const SessionListItem = observer(function SessionListItem({
  session,
  managedWorktree,
  selected,
  revealWhenSelected = false,
  integration,
  integrationUnavailable,
  handoff,
  fastTrack = false,
  associated = false,
  resolved,
  activity,
  backgroundJobs = [],
  childrenWorking,
  activityTime,
  wait,
  task,
  showIdleStatus = false,
  labels,
  avatarSeed,
  avatarsEnabled,
  charactersEnabled = false,
  source,
  focusMode = false,
  familyCollapsed,
  labelIds = [],
  availableLabels = [],
  renameInput,
  actionProps,
  onOpen,
  onToggleFamily,
  onSetLabels,
  onResolve,
  onContextMenu,
  onDragStart,
  phoneActions,
}: SessionListItemProps) {
  const phoneMenu = useTouchLayout() && phoneActions;
  const rowRef = useRef<HTMLDivElement>(null);
  const navigationRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // "nearest" leaves an already visible row exactly where it is.
    if (selected && revealWhenSelected) rowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected, revealWhenSelected]);
  const avatarVariant = charactersEnabled ? "artwork" : "square";
  const avatarInteraction = charactersEnabled
    ? { target: rowRef, activationTarget: navigationRef }
    : undefined;
  const isFamilyParent = Boolean(session.familyChildSessionIds?.length);
  const isFamilyChild =
    Boolean(session.familyParentSessionId) && session.familyParentSessionId !== session.sessionId;
  // The recursive navigator supplies its own indentation; keep its avatar column fixed.
  const indentFamilyChild = isFamilyChild && session.familyDepth !== 0;
  // Status badges include inherited and projected activity. Only the backend can
  // distinguish an executing turn from queued input at the point of Resolve.
  const canResolve = !handoff?.previousIndex && !isFamilyChild && Boolean(onResolve) && !phoneMenu;
  const familyResolveHint =
    !resolved && (isFamilyParent || session.familyParentSessionId === session.sessionId)
      ? "Resolve this family when no session is working. Pending inputs won’t run on restore."
      : undefined;
  const canSetLabels = !resolved && Boolean(onSetLabels);
  const branch = session.worktreeName ?? managedWorktree?.branch.replace(/^agent\//, "");
  const baseBranch = managedWorktree?.baseBranch.replace(/^agent\//, "");
  const defaultBranch = managedWorktree?.defaultBranch;
  const showBaseBranch =
    baseBranch !== undefined &&
    (defaultBranch
      ? managedWorktree?.baseBranch !== defaultBranch
      : managedWorktree?.baseBranch !== "main" && managedWorktree?.baseBranch !== "master");
  const hasActivityTime =
    Boolean(wait || task) || isActiveSessionActivity(activity) || Boolean(activityTime.trim());
  const waitReason =
    wait?.for === "user"
      ? activity && sessionActivityLabel(activity)
      : wait?.for === "merge-queue"
        ? wait.stopped
        : undefined;
  // The dots of work and of attention come first. The green one does not: a queued session needs
  // nothing from the user.
  const queueWait =
    wait?.for === "merge-queue" && activity !== "blocked" && !isActiveSessionActivity(activity)
      ? wait
      : undefined;
  const hasStatus = Boolean(activity || queueWait);
  const showJobs = !wait && isBackgroundActivity(activity) && backgroundJobs.length > 0;
  const detail = wait
    ? sessionHoldReason(wait)
    : showJobs
      ? backgroundJobs
          .map((job) => job.description)
          .filter(Boolean)
          .join("; ")
      : undefined;
  const contributionStats = managedWorktree?.contributionStats;
  // In narrow rows let metadata use the space under the avatar and status, keeping
  // their controls beside the title. Handoff rails span the full height.
  const underAvatar = branch && avatarsEnabled && !handoff && !session.familyDepth;
  const underStatus = branch && !phoneMenu && (hasStatus || canResolve || showIdleStatus);
  const titleSource =
    source?.kind === "project" && source.placement === "title" ? source : undefined;
  const hasDescription = Boolean(
    handoff ||
    integration ||
    (source && !titleSource) ||
    hasActivityTime ||
    branch ||
    contributionStats,
  );
  return (
    <div
      ref={rowRef}
      draggable={Boolean(onDragStart) && !renameInput}
      onDragStart={onDragStart}
      data-session-id={session.sessionId}
      data-navigation-item=""
      data-navigation-active={selected}
      data-associated={associated && !selected ? "true" : undefined}
      data-family-role={isFamilyChild ? "child" : isFamilyParent ? "parent" : "root"}
      className={cn(
        "session-item @container/session group group/session relative grid min-h-11 w-full items-center rounded-md text-sm tracking-[-0.005em] select-none transition-colors duration-200 ease-out motion-reduce:transition-none",
        focusMode && "min-h-14 text-sm",
        focusMode && charactersEnabled && "[&_[data-slot=avatar]]:size-7",
        avatarsEnabled
          ? indentFamilyChild
            ? focusMode
              ? "grid-cols-[4.25rem_minmax(0,1fr)]"
              : "grid-cols-[3.75rem_minmax(0,1fr)]"
            : focusMode
              ? "grid-cols-[3.25rem_minmax(0,1fr)]"
              : "grid-cols-[2.75rem_minmax(0,1fr)]"
          : "grid-cols-[1.25rem_minmax(0,1fr)]",
        selected
          ? "active text-sidebar-selection-foreground font-medium"
          : "text-muted-foreground hover:text-foreground",
        actionProps?.role === "option" &&
          (selected ? "bg-sidebar-active" : "hover:bg-sidebar-hover"),
        associated &&
          !selected && [
            associationHighlightClassName,
            "hover:bg-sidebar-hover focus-within:bg-sidebar-hover",
          ],
        canResolve && "can-resolve",
        selected && canResolve && "has-session-action",
      )}
    >
      {(!renameInput || handoff) && (
        <div
          data-slot="session-leading"
          className={cn(
            "relative grid h-full min-w-0 grid-cols-[1.25rem_minmax(0,1fr)] items-center justify-items-center",
            !avatarsEnabled && "grid-cols-1",
            underAvatar &&
              "@max-[18rem]/session:mt-1 @max-[18rem]/session:h-6 @max-[18rem]/session:self-start",
          )}
        >
          <DepthRails
            depth={session.familyDepth ?? 0}
            className="pointer-events-none absolute inset-y-0 left-0 w-2 flex-none"
          />
          {isFamilyParent && onToggleFamily && (
            <IconButton
              iconSize="inline"
              className={cn(
                "size-5 shrink-0 text-muted-foreground transition-transform",
                avatarsEnabled && "col-start-1 row-start-1",
                familyCollapsed && "-rotate-90",
              )}
              tooltip={familyCollapsed ? "Expand child sessions" : "Collapse child sessions"}
              ariaLabel={`${familyCollapsed ? "Expand" : "Collapse"} children of ${session.title}`}
              aria-expanded={!familyCollapsed}
              data-cake-hint="off"
              onClick={() => onToggleFamily(session.sessionId)}
            >
              <ChevronIcon />
            </IconButton>
          )}
          {handoff ? (
            <span
              aria-hidden="true"
              data-slot="handoff-rail"
              className="grid h-full col-end-[-1] grid-rows-[1fr_8px_1fr] justify-items-center text-muted-foreground/85"
            >
              {handoff.previousIndex && <span className="row-start-1 w-px bg-current opacity-55" />}
              <span
                className={cn(
                  "row-start-2 size-2",
                  handoff.previousIndex
                    ? "rounded-full border border-current"
                    : "rounded-[2px] bg-current",
                )}
              />
              {handoff.hasOlder && <span className="row-start-3 w-px bg-current opacity-55" />}
            </span>
          ) : avatarsEnabled && canSetLabels ? (
            <AvatarLabelPicker
              variant={avatarVariant}
              interaction={avatarInteraction}
              seed={avatarSeed}
              labels={availableLabels}
              value={labelIds}
              className="col-start-2 row-start-1 size-6"
              onChange={(next) => onSetLabels?.(session.sessionId, next)}
            />
          ) : (
            (avatarsEnabled || labels.length > 0) && (
              <SessionLabelIndicator
                avatar={
                  avatarsEnabled
                    ? { seed: avatarSeed, variant: avatarVariant, interaction: avatarInteraction }
                    : undefined
                }
                labels={labels}
                resolved={resolved}
                isFamilyParent={isFamilyParent}
              />
            )
          )}
        </div>
      )}
      {renameInput ?? (
        <NavItem
          ref={navigationRef}
          actionProps={
            waitReason ? { ...actionProps, "aria-description": waitReason } : actionProps
          }
          className={cn(
            "session-row col-start-2 h-full bg-transparent py-1.5 hover:bg-transparent [&>button]:h-full",
            underStatus &&
              "@max-[22rem]/session:[&>[data-slot=nav-trailing]]:self-start @max-[22rem]/session:[&>[data-slot=nav-trailing]]:-mt-0.5",
            focusMode && "py-2 text-sm",
            handoff?.previousIndex &&
              !selected &&
              "opacity-80 group-hover/session:opacity-100 group-focus-within/session:opacity-100",
          )}
          active={selected}
          onClick={() => onOpen(session.sessionId)}
          onContextMenu={onContextMenu}
          label={
            <span
              className="session-title flex min-w-0 items-center gap-1 truncate"
              data-tooltip={session.title}
            >
              {titleSource && (
                <span
                  data-slot="session-source"
                  data-tooltip={titleSource.name}
                  aria-hidden="true"
                  className="flex shrink-0"
                >
                  <Avatar
                    kind="project"
                    seed={titleSource.avatarSeed}
                    customIcon={titleSource.customIcon}
                    className="size-[18px]"
                    aria-hidden="true"
                  />
                </span>
              )}
              <span className="truncate">{session.title}</span>
              {integrationUnavailable && (
                <span className="shrink-0 text-xs text-muted-foreground">Unavailable</span>
              )}
              {titleSource && <span className="sr-only"> {titleSource.name}</span>}
              {session.purpose && <SessionPurposeIndicator purpose={session.purpose} />}
              {fastTrack && <FastTrackIndicator />}
            </span>
          }
          description={
            hasDescription && (
              <span
                className={cn(
                  "block",
                  underAvatar && "@max-[18rem]/session:-ml-8",
                  underStatus && "@max-[22rem]/session:-mr-7",
                )}
              >
                <span
                  data-slot="session-description"
                  className={cn(
                    "flex w-full min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-xs font-normal leading-none @max-[22rem]/session:gap-1",
                    focusMode && "text-xs leading-tight",
                    handoff && "gap-1",
                    selected ? "text-sidebar-selection-foreground/80" : "text-muted-foreground/80",
                  )}
                >
                  {integration && (
                    <IntegrationIcon integration={integration} className="size-3.5" />
                  )}
                  {handoff && (
                    <span className="truncate">
                      {integration?.name ??
                        (handoff.integration && handoff.integration !== "pi"
                          ? handoff.integration
                          : "Pi")}
                      {hasActivityTime && " ·"}
                    </span>
                  )}
                  {wait ? (
                    <SessionWaitStatus wait={wait} reason={waitReason} />
                  ) : showJobs ? (
                    <BackgroundJobReason jobs={backgroundJobs} />
                  ) : task ? (
                    <span
                      data-slot="session-task"
                      className="min-w-0 truncate text-xs text-muted-foreground"
                      data-tooltip={task}
                    >
                      {task}
                    </span>
                  ) : (
                    hasActivityTime && (
                      <SessionActivityTime
                        modifiedAt={session.modifiedAt}
                        workingStartedAt={session.workingStartedAt}
                        activity={activity}
                        childrenWorking={childrenWorking}
                        activityTime={activityTime}
                        focusMode={focusMode}
                      />
                    )
                  )}
                  {handoff?.previousIndex ? (
                    <span className="truncate">· #{handoff.previousIndex}</span>
                  ) : handoff?.showCurrent ? (
                    <span className="truncate">· Current</span>
                  ) : null}
                  <ContributionStatsText stats={contributionStats} showZero />
                  {branch && (
                    <span
                      data-slot="session-worktree"
                      className="@container/branch inline-flex min-w-[min(23%,5rem)] flex-1 items-center gap-1"
                      data-tooltip={showBaseBranch ? `${branch} → ${baseBranch}` : branch}
                    >
                      {managedWorktree && (
                        <WorktreeStatusIcon
                          state={managedWorktree.state}
                          className="shrink-0 @max-[4.5rem]/branch:sr-only"
                        />
                      )}
                      <span className="truncate">
                        <span>{branch}</span>
                        {showBaseBranch && (
                          <>
                            <span aria-hidden="true"> → </span>
                            <span>{baseBranch}</span>
                          </>
                        )}
                      </span>
                    </span>
                  )}
                  {source && !titleSource && !showJobs && (
                    <span
                      data-slot="session-source"
                      className="flex min-w-0 items-center gap-1 overflow-hidden"
                      data-tooltip={source.name}
                    >
                      {source.kind === "cake-chat" ? (
                        <CakeIcon />
                      ) : source.showAvatar ? (
                        <Avatar
                          kind="project"
                          seed={source.avatarSeed}
                          customIcon={source.customIcon}
                          className="size-[18px]"
                          aria-hidden="true"
                        />
                      ) : null}
                      <span className="truncate">{source.name}</span>
                    </span>
                  )}
                </span>
                {detail && (
                  <span
                    data-slot="session-detail"
                    className="mt-0.5 block truncate"
                    data-tooltip={detail}
                  >
                    {detail}
                  </span>
                )}
              </span>
            )
          }
          trailing={
            (hasStatus || canResolve || showIdleStatus || phoneMenu) && (
              <div className="flex items-center">
                {(hasStatus || canResolve || showIdleStatus) && (
                  <div
                    className={cn(
                      "session-meta relative grid size-6 shrink-0 place-items-center",
                      // Beside a tablet's actions button, an empty place only costs the title room.
                      phoneMenu && !hasStatus && "touch:hidden phone:grid",
                    )}
                    data-slot="own-activity"
                    aria-label={hasStatus ? undefined : "Idle"}
                    data-tooltip={hasStatus ? undefined : "Idle"}
                  >
                    {hasStatus && (
                      <span
                        className={cn(
                          "pointer-events-none col-start-1 row-start-1 flex items-center justify-center",
                          canResolve &&
                            "group-hover/session:opacity-0 group-focus-within/session:opacity-0",
                        )}
                      >
                        {queueWait ? (
                          <MergeQueueIndicator wait={queueWait} />
                        ) : (
                          <SessionActivityIndicator activity={activity} />
                        )}
                      </span>
                    )}
                    {canResolve && (
                      <IconButton
                        iconSize="inline"
                        className={cn(
                          "session-resolve-action col-start-1 row-start-1 size-6 flex items-center justify-center rounded transition-opacity",
                          selected && !hasStatus
                            ? "text-sidebar-selection-foreground/80 opacity-100 hover:bg-sidebar-hover hover:text-sidebar-selection-foreground"
                            : "text-muted-foreground opacity-0 hover:bg-sidebar-hover hover:text-foreground group-hover/session:opacity-100 group-focus-within/session:opacity-100",
                        )}
                        tooltip={familyResolveHint ?? (resolved ? "Restore" : "Resolve")}
                        wrapTooltip={Boolean(familyResolveHint)}
                        aria-description={familyResolveHint}
                        ariaLabel={`${resolved ? "Restore" : "Resolve"} ${session.title}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onResolve?.(session.sessionId, !resolved);
                        }}
                      >
                        {resolved ? <RestoreIcon /> : <ResolveIcon />}
                      </IconButton>
                    )}
                  </div>
                )}
                {phoneMenu}
              </div>
            )
          }
        />
      )}
    </div>
  );
});
