import { observable, Store, untracked } from "r-state-tree";
import type {
  UiPart,
  WorkLogsExpansion,
  WorkLogViewMode,
} from "../../contracts/conversations/session-contract";
import { workLogChangeChunks } from "../../utils/turn-diff";
import { isPositionalGroupKey, workLogGroupKeys } from "../../utils/work-log-groups";
import { ClientContext } from "./context/ClientContext";
import { ChatPresentationContext } from "./context/ChatPresentationContext";
import { HostConnectionContext } from "./context/HostConnectionContext";

export interface WorkLogPresentationCapabilities {
  viewMode?(): WorkLogViewMode | undefined;
  setViewMode?(mode: WorkLogViewMode): void;
  expansion?(): WorkLogsExpansion | undefined;
  setExpansion?(expansion: WorkLogsExpansion): void;
}

export interface WorkLogPresentationStoreProps {
  parts(): UiPart[];
  presentation?: WorkLogPresentationCapabilities;
}

export interface WorkLogTimerState {
  startedAt: number;
  endedAt?: number;
}

export interface WorkLogChangeSummary {
  editCount: number;
  additions: number;
  deletions: number;
}

/** Owns work-log change summaries, display preferences, disclosure, and elapsed-time resources. */
export class WorkLogPresentationStore extends Store<WorkLogPresentationStoreProps> {
  homeDirectory: string | undefined;
  private localViewMode: WorkLogViewMode = "auto";
  private localExpansion: WorkLogsExpansion = "collapsed";
  readonly itemOverrides = observable(new Map<string, boolean>());
  readonly groupOverrides = observable(new Map<string, boolean>());
  /** Logs with edits whose steps the user showed or hid above the diff. */
  readonly stepsOverrides = observable(new Map<string, boolean>());
  readonly timers = observable(new Map<string, WorkLogTimerState>());
  private tickNow = 0;
  private tickInterval: ReturnType<typeof setInterval> | undefined;

  constructor(props: WorkLogPresentationStore["props"]) {
    super(props);
    untracked(() => this.syncTimers());
    this.reaction(
      () =>
        this.props
          .parts()
          .flatMap((part) =>
            part.kind === "tool"
              ? [`${part.id}\u0000${part.state}\u0000${part.startedAt}\u0000${part.durationMs}`]
              : part.kind === "reasoning"
                ? [`${part.id}\u0000${part.status}`]
                : [],
          )
          .join("\u0001"),
      () => this.syncTimers(),
    );
    this.reaction(
      () => this.expansion,
      // A shared preference change resets every chat, not just its initiating control.
      () => this.resetOverrides(),
    );
    this.effect(() => () => this.stopTick());
    this.effect(() => {
      if (HostConnectionContext.consume(this)?.connected === false) return;
      if (untracked(() => this.homeDirectory) === undefined) void this.loadHomeDirectory();
    });
  }

  private async loadHomeDirectory() {
    const client = ClientContext.consume(this);
    if (!client) return;
    try {
      const home = await client.application.getHomeDirectory({ signal: this.signal });
      if (!this.signal.aborted) this.homeDirectory = home;
    } catch {
      // Path shortening is optional; retain the full display path if lookup fails.
    }
  }

  private get timingActive() {
    for (const timer of this.timers.values()) if (timer.endedAt === undefined) return true;
    return false;
  }

  syncTimers() {
    const now = Date.now();
    const parts = this.props.parts();
    const retainedPartIds = new Set<string>();
    for (const part of parts) {
      retainedPartIds.add(part.id);
      const timer = this.timers.get(part.id);
      if (part.kind === "reasoning") {
        // Pi does not persist per-block reasoning durations. Time only blocks
        // observed streaming here, then freeze them when that block completes.
        if (part.status === "streaming") {
          this.timers.set(part.id, { startedAt: timer?.startedAt ?? now });
        } else if (timer && timer.endedAt === undefined) {
          this.timers.set(part.id, { ...timer, endedAt: now });
        }
        continue;
      }
      if (part.kind !== "tool") continue;
      // The calls inside a script open and close like top-level ones.
      for (const call of part.nestedCalls?.calls ?? []) retainedPartIds.add(call.id);
      if (part.state === "running" || part.state === "approval") {
        if (part.startedAt === null) {
          this.timers.delete(part.id);
        } else {
          // A fresh authoritative live snapshot can resume an observed terminal
          // preview, or supply the original start after reconnect.
          this.timers.set(part.id, { startedAt: part.startedAt ?? timer?.startedAt ?? now });
        }
      } else if (part.durationMs !== undefined) {
        const startedAt = part.startedAt ?? timer?.startedAt ?? now - part.durationMs;
        this.timers.set(part.id, {
          startedAt,
          endedAt: startedAt + part.durationMs,
        });
      } else if (timer && timer.endedAt === undefined) {
        this.timers.set(part.id, { ...timer, endedAt: now });
      }
    }
    for (const partId of this.timers.keys()) {
      if (!retainedPartIds.has(partId)) this.timers.delete(partId);
    }
    for (const partId of this.itemOverrides.keys()) {
      if (!retainedPartIds.has(partId)) this.itemOverrides.delete(partId);
    }
    const retainedGroupIds = new Set(workLogGroupKeys(parts));
    for (const overrides of [this.groupOverrides, this.stepsOverrides])
      for (const groupId of overrides.keys()) {
        if (isPositionalGroupKey(groupId) && !retainedGroupIds.has(groupId))
          overrides.delete(groupId);
      }
    if (this.timingActive) this.startTick();
    else this.stopTick();
  }

  private startTick() {
    if (this.tickInterval !== undefined) return;
    this.tickNow = Date.now();
    // Labels show whole seconds only.
    this.tickInterval = setInterval(() => {
      this.tickNow = Date.now();
    }, 1_000);
  }

  private stopTick() {
    if (this.tickInterval === undefined) return;
    clearInterval(this.tickInterval);
    this.tickInterval = undefined;
  }

  changeSummary(parts: readonly UiPart[]): WorkLogChangeSummary {
    const changes = workLogChangeChunks(parts);
    return changes.reduce(
      (summary, change) => ({
        editCount: summary.editCount + 1,
        additions: summary.additions + change.additions,
        deletions: summary.deletions + change.deletions,
      }),
      { editCount: 0, additions: 0, deletions: 0 },
    );
  }

  elapsedMs(partId: string): number | undefined {
    const timer = this.timers.get(partId);
    if (!timer) return undefined;
    return Math.max(0, (timer.endedAt ?? this.tickNow) - timer.startedAt);
  }

  elapsedMsRange(startPartId: string, endPartId: string): number | undefined {
    const start = this.timers.get(startPartId);
    const end = this.timers.get(endPartId);
    if (!start) return this.elapsedMs(endPartId);
    return Math.max(0, (end?.endedAt ?? this.tickNow) - start.startedAt);
  }

  private get presentation() {
    return this.props.presentation ?? ChatPresentationContext.consume(this)?.workLogPresentation;
  }

  get viewMode(): WorkLogViewMode {
    return this.presentation?.viewMode?.() ?? this.localViewMode;
  }

  setViewMode(mode: WorkLogViewMode) {
    if (this.presentation?.setViewMode) this.presentation.setViewMode(mode);
    else this.localViewMode = mode;
  }

  cycleViewMode() {
    this.setViewMode(this.viewMode === "auto" ? "diff" : this.viewMode === "diff" ? "log" : "auto");
  }

  get expansion(): WorkLogsExpansion {
    return this.presentation?.expansion?.() ?? this.localExpansion;
  }

  setExpansion(expansion: WorkLogsExpansion) {
    if (this.presentation?.setExpansion) this.presentation.setExpansion(expansion);
    else this.localExpansion = expansion;
    this.resetOverrides();
  }

  private resetOverrides() {
    this.itemOverrides.clear();
    this.groupOverrides.clear();
    // Shown steps stay shown on every setting. Hidden ones must not stay hidden on Full.
    for (const [groupId, open] of this.stepsOverrides)
      if (!open) this.stepsOverrides.delete(groupId);
  }

  cycleExpansion() {
    this.setExpansion(
      this.expansion === "collapsed"
        ? "expanded"
        : this.expansion === "expanded"
          ? "fully-expanded"
          : "collapsed",
    );
  }

  groupOpen(groupId: string, hasDiff: boolean): boolean {
    const override = this.groupOverrides.get(groupId);
    if (override !== undefined) return override;
    if (this.expansion === "collapsed") return false;
    if (this.viewMode === "diff" && !hasDiff) return false;
    return true;
  }

  setGroupOpen(groupId: string, open: boolean) {
    this.groupOverrides.set(groupId, open);
  }

  /** Whether a log that shows its diff also lists its steps. */
  stepsOpen(groupId: string): boolean {
    return this.stepsOverrides.get(groupId) ?? this.expansion === "fully-expanded";
  }

  setStepsOpen(groupId: string, open: boolean) {
    this.stepsOverrides.set(groupId, open);
  }

  itemOpen(partId: string): boolean {
    return this.itemOverrides.get(partId) ?? this.expansion === "fully-expanded";
  }

  setItemOpen(partId: string, open: boolean) {
    this.itemOverrides.set(partId, open);
  }
}
