import { useRef, useState, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import type {
  ExistingWorktreeCandidate,
  WorktreeCreationStore,
} from "../stores/WorktreeCreationStore";
import type { MergeQueueEntry } from "../stores/MergeQueueStore";
import type { WorktreeStore } from "../stores/WorktreeStore";
import type { SessionWait } from "../lib/session-wait";
import type { IntegrationIdentity } from "../../contracts/integrations/icons";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import {
  Confirmation,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationDescription,
  ConfirmationTitle,
} from "./ai-elements/confirmation";
import { CloudWorkspaceBadge } from "./cloud-workspace-badge";
import { IconButton } from "./ui/icon-button";
import { IconSizeProvider } from "./ui/icon-size";
import {
  BranchIcon,
  CautionIcon,
  ChevronDownIcon,
  CloseIcon,
  FolderIcon,
  MergeIcon,
  MergeQueueIcon,
  MergeResolveIcon,
  PullRequestIcon,
  RebaseIcon,
  ResolveIcon,
  RestoreIcon,
  TrashIcon,
} from "./ui/icons";
import { IntegrationIcon } from "./ui/integration-icon";
import { LoadingState } from "./ui/loading-state";
import { SessionWaitStatus } from "./ui/session-wait-status";
import { Popover, PopoverContent, PopoverIconTrigger } from "./ui/popover";
import { TooltipBubble, useTooltip } from "./ui/tooltip";
import { WorktreePromptConfirmation } from "./worktree-prompt-confirmation";
import { WorktreePillAction } from "./worktree-pill-action";
import { WorktreeStatusIcon } from "./worktree-status-icon";
import { cn } from "@/lib/utils";
import { ComposerCap } from "./ui/composer-cap";
import { SearchableChoiceList } from "./ui/searchable-choice-list";

/** Case-insensitive title or branch match, presented as title over `branch → base`. */
function existingWorktreeChoices(candidates: readonly ExistingWorktreeCandidate[], query: string) {
  const needle = query.trim().toLocaleLowerCase();
  return candidates
    .filter(
      (record) =>
        !needle ||
        record.sessionTitle.toLocaleLowerCase().includes(needle) ||
        record.branch
          .replace(/^agent\//, "")
          .toLocaleLowerCase()
          .includes(needle),
    )
    .map((record) => ({
      id: record.worktreePath,
      label: record.sessionTitle,
      description: `${record.branch.replace(/^agent\//, "")} → ${record.baseBranch.replace(/^agent\//, "")}`,
      icon: <PullRequestIcon />,
    }));
}

export interface WorktreePillProps {
  creation: WorktreeCreationStore;
  actions: WorktreeStore;
  record?: WorktreeRecord;
  sessionId: string;
  projectPath: string;
  resolved?: boolean;
  isFamilyChild?: boolean;
  /** Pull-request projects never merge through Cake; their sessions resolve instead. */
  landing?: "merge" | "pull-request";
  /** The user's own way into the project's merge queue. */
  mergeQueue?: MergeQueueEntry;
  /** What the session waits for. Only the merge queue shows here. */
  queueWait?: SessionWait;
  /** An unsent session, which still chooses its checkout. */
  configuring?: boolean;
  onConfigured(): void;
  /** What the session runs on; absent for Pi. */
  integration?: IntegrationIdentity;
  /** One-line session statuses, sharing whichever bar this session shows. */
  status?: ReactNode;
  /** Integration name of a cloud/remote workspace session; replaces all local git controls. */
  cloudWorkspace?: string;
  /** That session's own web page, if its integration supplied one. */
  cloudWorkspaceUrl?: string;
}

/** Horizontal session-start choices and deterministic worktree actions for running sessions. */
export const WorktreePill = observer(function WorktreePill({
  creation,
  actions,
  record: knownRecord,
  sessionId,
  projectPath,
  resolved = false,
  isFamilyChild = false,
  landing = "merge",
  mergeQueue,
  queueWait,
  configuring = false,
  onConfigured,
  integration,
  status: sessionStatus,
  cloudWorkspace,
  cloudWorkspaceUrl,
}: WorktreePillProps) {
  const [existingOpen, setExistingOpen] = useState(false);
  const [discardConfirmationOpen, setDiscardConfirmationOpen] = useState(false);
  const branchRef = useRef<HTMLSpanElement>(null);
  const { anchor: tooltipAnchor, hide: hideTooltip, show: showTooltip } = useTooltip();
  const choice = creation.choice(sessionId);
  // Session-start choices are the only surface that needs the full worktree candidate list.
  const candidates = configuring ? creation.candidates(projectPath) : [];
  const status = actions.status;
  const busy = actions.isBusy || actions.stalled || creation.isPreparing(sessionId);

  const choose = (next: Parameters<WorktreeCreationStore["select"]>[1]) => {
    creation.select(sessionId, next);
    setExistingOpen(false);
    queueMicrotask(onConfigured);
  };
  const run = (operation: Promise<unknown>) => {
    setDiscardConfirmationOpen(false);
    void operation.catch(() => undefined);
  };

  const integrationIcon = integration && (
    <IntegrationIcon integration={integration} className="mx-1 size-[18px]" />
  );

  if (resolved)
    return (
      <ComposerCap
        data-testid="resolved-session-notice"
        data-slot="worktree-pill"
        className="flex-row flex-wrap items-center gap-x-2 gap-y-1 text-xs"
        role="status"
      >
        {integrationIcon}
        <strong className="font-semibold text-foreground">Resolved session</strong>
        <span className="text-muted-foreground">
          Send a message to restore this session and continue working.
        </span>
        {sessionStatus}
      </ComposerCap>
    );

  // The agent's workspace lives in the cloud: no local branch, checkout or landing controls.
  if (cloudWorkspace !== undefined)
    return (
      <ComposerCap
        data-testid="cloud-workspace"
        data-slot="worktree-pill"
        className="gap-1 text-xs"
      >
        <div className="flex min-w-0 items-center gap-1">
          <CloudWorkspaceBadge
            name={cloudWorkspace}
            integration={integration}
            url={cloudWorkspaceUrl}
          />
          {sessionStatus}
        </div>
      </ComposerCap>
    );

  if (configuring) {
    const selectedExisting =
      choice.kind === "reuse"
        ? candidates.find((record) => record.worktreePath === choice.worktreePath)
        : undefined;
    return (
      <ComposerCap
        data-testid="worktree-pill"
        data-slot="worktree-pill"
        className="flex-row flex-wrap items-center gap-1 text-xs"
      >
        {integrationIcon}
        {creation.isPreparing(sessionId) && (
          <div className="mb-1 w-full" data-testid="worktree-creation-progress">
            <LoadingState
              label="Creating worktree and running setup commands"
              variant="Dots"
              startedAt={creation.preparingStartedAt(sessionId)}
            />
          </div>
        )}
        <IconButton
          disabled={busy}
          tooltip="Current checkout"
          aria-pressed={choice.kind === "current"}
          className={cn(
            "flex h-7.5 w-auto shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-normal shadow-none @max-[460px]/worktree:w-7.5 @max-[460px]/worktree:gap-0 @max-[460px]/worktree:px-0",
            choice.kind === "current" &&
              "bg-muted text-foreground aria-pressed:bg-muted aria-pressed:text-foreground aria-pressed:hover:bg-muted aria-pressed:hover:text-foreground",
          )}
          onClick={() => choose({ kind: "current" })}
        >
          <FolderIcon />
          <span className="@max-[460px]/worktree:sr-only">Current checkout</span>
        </IconButton>
        <IconButton
          disabled={busy}
          tooltip="New worktree"
          aria-pressed={choice.kind === "new"}
          className={cn(
            "flex h-7.5 w-auto shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-normal shadow-none @max-[460px]/worktree:w-7.5 @max-[460px]/worktree:gap-0 @max-[460px]/worktree:px-0",
            choice.kind === "new" &&
              "bg-muted text-foreground aria-pressed:bg-muted aria-pressed:text-foreground aria-pressed:hover:bg-muted aria-pressed:hover:text-foreground",
          )}
          onClick={() => choose({ kind: "new" })}
        >
          <BranchIcon />
          <span className="@max-[460px]/worktree:sr-only">New worktree</span>
        </IconButton>
        <Popover open={existingOpen} onOpenChange={setExistingOpen}>
          <PopoverIconTrigger
            disabled={busy || candidates.length === 0}
            tooltip="Choose existing worktree"
            className={cn(
              "flex h-7.5 w-auto shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-normal shadow-none @max-[460px]/worktree:w-7.5 @max-[460px]/worktree:gap-0 @max-[460px]/worktree:px-0",
              choice.kind === "reuse" &&
                "bg-muted text-foreground aria-expanded:bg-muted aria-expanded:text-foreground",
            )}
          >
            <PullRequestIcon />
            <span className="max-w-56 truncate @max-[460px]/worktree:sr-only">
              {selectedExisting
                ? `${selectedExisting.sessionTitle} (${selectedExisting.branch.replace(/^agent\//, "")})`
                : "Existing worktree"}
            </span>
            <IconSizeProvider size="inline">
              <ChevronDownIcon />
            </IconSizeProvider>
          </PopoverIconTrigger>
          <PopoverContent
            align="start"
            side="top"
            aria-label="Existing worktrees"
            initialFocusSelector='[role="combobox"]'
            className="flex w-96 flex-col overflow-hidden p-0"
          >
            <SearchableChoiceList
              searchLabel="Filter worktrees"
              choicesLabel="Worktrees"
              emptyMessage="No matching worktrees"
              choices={(query) => existingWorktreeChoices(candidates, query)}
              selectedId={choice.kind === "reuse" ? choice.worktreePath : undefined}
              onSelect={(worktreePath) => choose({ kind: "reuse", worktreePath })}
            />
          </PopoverContent>
        </Popover>
        {sessionStatus}
      </ComposerCap>
    );
  }

  // The catalog Model receives authoritative worktree lifecycle events. Do not let an
  // older status request temporarily mask its landed state.
  const record = knownRecord ?? status?.record;
  if (!record)
    return integration || sessionStatus ? (
      <ComposerCap>
        <div className="flex h-7.5 min-w-0 items-center gap-1.5 px-2 text-xs">
          {integration && (
            <span
              data-testid="integration-badge"
              className="flex min-w-0 items-center gap-1.5 text-foreground"
            >
              <IntegrationIcon integration={integration} decorative className="size-[18px]" />
              <span className="min-w-0 truncate">{integration.name}</span>
            </span>
          )}
          {sessionStatus}
        </div>
      </ComposerCap>
    ) : null;

  const branch = record.branch.replace(/^agent\//, "");
  const landed = record.state === "landed";
  const hasUncommittedChanges = (status?.dirtyCount ?? 0) > 0;
  const hasCommits = (status?.aheadCount ?? 0) > 0;
  const hasWorkToMerge = hasUncommittedChanges || hasCommits;
  const hasNewCommitsSinceLanding = landed && status?.record.state === "landed" && hasCommits;
  const hasWorkSinceLanding = landed && status?.record.state === "landed" && hasWorkToMerge;
  const statusDisabledReason = status ? undefined : "Loading worktree status…";
  const sessionDisabledReason = actions.isSessionRunning
    ? "Wait for the session to finish before using worktree actions."
    : undefined;
  const operationDisabledReason =
    sessionDisabledReason ??
    (actions.isQueued
      ? "Another merge is already in progress. This merge will start automatically."
      : busy
        ? "A worktree operation is already in progress."
        : undefined);
  const mergeDisabledReason =
    (actions.canReplaceAutomaticPause && !creation.isPreparing(sessionId)
      ? sessionDisabledReason
      : operationDisabledReason) ??
    statusDisabledReason ??
    (!hasWorkToMerge ? "There are no changes or commits to merge." : undefined);
  const queueChange = landing === "merge" ? mergeQueue?.change : undefined;
  const inQueue = queueChange?.queued === true;
  const rebaseDisabledReason =
    operationDisabledReason ??
    (inQueue ? "Take the work out of the merge queue before rebasing." : undefined) ??
    statusDisabledReason ??
    (hasUncommittedChanges ? "Commit or discard changes before rebasing." : undefined);
  const addDisabledReason =
    operationDisabledReason ??
    statusDisabledReason ??
    (hasUncommittedChanges
      ? "Commit or discard changes before adding this work."
      : !hasCommits
        ? "There are no commits to merge."
        : undefined);
  const mergeLabel =
    actions.phase === "committing"
      ? "Committing…"
      : actions.isQueued
        ? "Waiting to merge…"
        : actions.phase === "landing"
          ? "Merging…"
          : actions.phase === "resolving"
            ? "Resolving conflicts…"
            : hasUncommittedChanges
              ? "Commit & merge"
              : "Merge";
  const mergeAndResolveLabel = "Merge & resolve";
  const newCommitCount = status?.aheadCount ?? 0;
  const landNewCommitsLabel =
    actions.phase === "committing"
      ? "Committing…"
      : actions.isQueued
        ? "Waiting to land…"
        : actions.phase === "landing"
          ? "Landing…"
          : actions.phase === "resolving"
            ? "Resolving conflicts…"
            : hasUncommittedChanges
              ? hasCommits
                ? `Commit & land ${newCommitCount === 1 ? "new commit" : "new commits"}`
                : "Commit & land"
              : `Land ${newCommitCount === 1 ? "new commit" : "new commits"}`;
  const merges = landing === "merge";
  const targetWarning = !merges
    ? undefined
    : status?.targetDirty
      ? "The merge target has uncommitted changes."
      : status && !status.targetOnBranch
        ? `Switch the merge target to ${status.targetBranch} first.`
        : undefined;
  const tooltipLabel = tooltipAnchor === branchRef.current ? branch : targetWarning;

  return (
    <ComposerCap data-testid="worktree-pill" data-slot="worktree-pill" className="gap-1">
      {/* Wrap rather than overflow: a nowrap end-aligned row spills out of the cap's start
          edge. The branch keeps a readable basis and takes nearly all shared free space, so
          actions sit at the end beside it but fill their own row, start-aligned, once wrapped. */}
      <div
        className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs"
        data-testid="worktree-pill-toolbar"
      >
        <div className="flex h-7.5 min-w-0 flex-[9999_1_6rem] items-center gap-1.5 px-2 text-xs font-normal text-foreground">
          {integrationIcon}
          <span
            ref={branchRef}
            className="flex h-full min-w-0 items-center gap-1.5"
            data-testid="worktree-branch"
            tabIndex={0}
            onMouseEnter={(event) => showTooltip(event.currentTarget)}
            onMouseLeave={hideTooltip}
            onFocus={(event) => showTooltip(event.currentTarget)}
            onBlur={hideTooltip}
          >
            <WorktreeStatusIcon state={record.state} className="shrink-0" />
            <span className="min-w-0 truncate">{branch}</span>
          </span>
          {targetWarning && (
            <span
              className="shrink-0 cursor-default text-warning"
              data-testid="worktree-target-warning"
              role="img"
              aria-label={targetWarning}
              tabIndex={0}
              onMouseEnter={(event) => showTooltip(event.currentTarget)}
              onMouseLeave={hideTooltip}
              onFocus={(event) => showTooltip(event.currentTarget)}
              onBlur={hideTooltip}
            >
              <CautionIcon />
            </span>
          )}
          {sessionStatus && <div className="ml-1.5 flex min-w-8 flex-1">{sessionStatus}</div>}
        </div>
        {tooltipAnchor && tooltipLabel && (
          <TooltipBubble
            label={tooltipLabel}
            anchor={tooltipAnchor}
            placement={tooltipAnchor === branchRef.current ? "above" : "below"}
          />
        )}
        <div className="flex min-w-0 flex-[1_1_auto] flex-wrap items-center gap-1">
          {status && (!landed || hasWorkSinceLanding) && status.behindCount > 0 && (
            <WorktreePillAction
              icon={<RebaseIcon />}
              aria-label="Rebase"
              tooltip="Rebase onto target branch"
              disabledReason={rebaseDisabledReason}
              onClick={() => run(actions.rebase())}
            >
              {actions.phase === "rebasing"
                ? "Rebasing…"
                : actions.phase === "resolving-rebase"
                  ? "Resolving rebase…"
                  : "Rebase"}
            </WorktreePillAction>
          )}
          {merges && !landed && (
            <>
              <WorktreePillAction
                icon={<MergeIcon />}
                aria-label={mergeLabel}
                tooltip={hasUncommittedChanges ? "Commit changes and merge" : "Merge worktree"}
                disabledReason={mergeDisabledReason}
                onClick={() => run(actions.commitAndMerge(true))}
              >
                {mergeLabel}
              </WorktreePillAction>
              {!isFamilyChild && (
                <WorktreePillAction
                  icon={<MergeResolveIcon />}
                  aria-label={mergeAndResolveLabel}
                  tooltip={
                    hasUncommittedChanges
                      ? "Commit changes, merge, and resolve sessions"
                      : "Merge and resolve sessions"
                  }
                  disabledReason={mergeDisabledReason}
                  onClick={() => run(actions.commitAndMerge(true, true))}
                >
                  {mergeAndResolveLabel}
                </WorktreePillAction>
              )}
            </>
          )}
          {merges && hasWorkSinceLanding && (
            <WorktreePillAction
              icon={<MergeIcon />}
              aria-label={landNewCommitsLabel}
              tooltip={
                hasUncommittedChanges
                  ? "Commit changes and land"
                  : "Land commits added since the previous landing"
              }
              disabledReason={mergeDisabledReason}
              onClick={() => run(actions.commitAndMerge(true))}
            >
              {landNewCommitsLabel}
            </WorktreePillAction>
          )}
          {queueChange &&
            !isFamilyChild &&
            !record.parentWorktreePath &&
            (inQueue ? (
              <WorktreePillAction
                icon={<CloseIcon size={14} />}
                aria-label="Take out of merge queue"
                tooltip="Take this work out of the merge queue"
                disabled={queueChange.pending}
                onClick={() => void queueChange.run()}
              >
                Take out of queue
              </WorktreePillAction>
            ) : (
              (!landed || hasWorkSinceLanding) && (
                <WorktreePillAction
                  icon={<MergeQueueIcon />}
                  aria-label="Add to merge queue"
                  tooltip="Check and merge the committed work with the project’s merge queue"
                  disabled={queueChange.pending}
                  disabledReason={addDisabledReason}
                  onClick={() => void queueChange.run()}
                >
                  Add to merge queue
                </WorktreePillAction>
              )
            ))}
          {(!merges || (landed && !hasWorkSinceLanding)) && !isFamilyChild && (
            <WorktreePillAction
              icon={<ResolveIcon />}
              aria-label="Resolve"
              tooltip="Resolve sessions; deletes the worktree folder unless it has uncommitted changes. Unmerged work stays on its branch."
              disabledReason={operationDisabledReason}
              onClick={() => run(actions.resolve())}
            >
              {actions.phase === "resolving-session" ? "Resolving…" : "Resolve"}
            </WorktreePillAction>
          )}
          {actions.stalled && !actions.promptConfirmation && (
            <>
              {actions.canRetryLanding && (merges || actions.isRebaseOperation) && (
                <WorktreePillAction
                  icon={<RestoreIcon />}
                  aria-label="Retry"
                  tooltip="Retry worktree operation"
                  disabledReason={sessionDisabledReason}
                  onClick={() => run(actions.retryLanding())}
                >
                  Retry
                </WorktreePillAction>
              )}
              <WorktreePillAction
                icon={<CloseIcon size={14} />}
                aria-label="Dismiss"
                tooltip="Dismiss worktree operation"
                disabledReason={sessionDisabledReason}
                onClick={() => run(actions.cancelLanding())}
              >
                Dismiss
              </WorktreePillAction>
            </>
          )}
          {actions.isQueued && (
            <WorktreePillAction
              icon={<CloseIcon size={14} />}
              aria-label="Cancel queued merge"
              tooltip="Remove this merge from the queue"
              onClick={() => run(actions.cancelLanding())}
            >
              Cancel
            </WorktreePillAction>
          )}
          {(!landed || isFamilyChild) && (
            <Popover open={discardConfirmationOpen} onOpenChange={setDiscardConfirmationOpen}>
              <WorktreePillAction
                popoverTrigger
                icon={<TrashIcon />}
                aria-label={isFamilyChild ? "Discard" : "Discard & resolve"}
                tooltip={
                  isFamilyChild ? "Discard worktree" : "Discard worktree and resolve sessions"
                }
                tone="destructive"
                disabledReason={operationDisabledReason}
              >
                {actions.phase === "discarding"
                  ? "Discarding…"
                  : isFamilyChild
                    ? "Discard"
                    : "Discard & resolve"}
              </WorktreePillAction>
              <PopoverContent align="end" side="top" className="!w-80 !p-0">
                <Confirmation className="border-0 shadow-none">
                  <ConfirmationTitle>Discard this worktree?</ConfirmationTitle>
                  <ConfirmationDescription>
                    {isFamilyChild
                      ? "The worktree and its branch will be deleted, and all unmerged work will be lost. The Session Family will remain active."
                      : "The worktree and its branch will be deleted, all unmerged work will be lost, and its sessions will be resolved."}
                  </ConfirmationDescription>
                  <ConfirmationActions>
                    <ConfirmationAction
                      variant="outline"
                      onClick={() => setDiscardConfirmationOpen(false)}
                    >
                      Cancel
                    </ConfirmationAction>
                    <ConfirmationAction
                      variant="destructive"
                      onClick={() => run(actions.discard(false, !isFamilyChild))}
                    >
                      {isFamilyChild ? "Discard" : "Discard & resolve"}
                    </ConfirmationAction>
                  </ConfirmationActions>
                </Confirmation>
              </PopoverContent>
            </Popover>
          )}
        </div>
      </div>
      {actions.promptConfirmation && (
        <WorktreePromptConfirmation confirmation={actions.promptConfirmation} actions={actions} />
      )}
      {hasNewCommitsSinceLanding && !actions.isQueued && (
        <p className="px-2 text-xs text-muted-foreground">
          {newCommitCount} new {newCommitCount === 1 ? "commit" : "commits"} since landing
        </p>
      )}
      {actions.isQueued && (
        <p className="px-2 text-xs text-muted-foreground">{actions.queuedStatus}</p>
      )}
      {inQueue && queueWait?.for === "merge-queue" && (
        <div role="status" className="px-2">
          <SessionWaitStatus wait={queueWait} />
        </div>
      )}
      {mergeQueue?.problem && (
        <p
          role="status"
          className="max-h-32 overflow-y-auto px-2 text-xs whitespace-pre-line text-destructive"
        >
          {mergeQueue.problem}
        </p>
      )}
      {actions.stalled && !actions.promptConfirmation && (
        <p role="status" className="px-2 text-xs text-warning">
          {actions.pausedStatus}
        </p>
      )}
      {actions.error && <p className="px-2 text-xs text-destructive">{actions.error}</p>}
    </ComposerCap>
  );
});
