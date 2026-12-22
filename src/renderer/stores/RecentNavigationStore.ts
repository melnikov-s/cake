import { computed, Store } from "r-state-tree";
import { recentStepDirection } from "../lib/message-selection-keys";
import type { AppShellStore } from "./AppShellStore";
import type { RecentDestination } from "./ProjectRailStore";

/** Joins separate quick taps into one walk. A held key is joined by waiting for its release. */
const settleMs = 200;

/**
 * Shift+Up/Down through Recents. Each press only moves the highlight. An item opens once the
 * key is released and no further press follows, because opening can start remote work: items
 * passed over are never opened, not opened and then cancelled.
 */
export class RecentNavigationStore extends Store<{
  shell: AppShellStore;
  recents(): readonly RecentDestination[];
  /** Abandons an open that has not landed, leaving the visible conversation alone. */
  cancelOpening(): void;
  open(recent: RecentDestination): Promise<boolean | void>;
  reportError(error: unknown): void;
}> {
  /** The highlighted item while it differs from the open conversation. */
  target: string | undefined;
  private opening: { readonly sessionId: string } | undefined;
  private startingOpen = false;
  private held = false;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;

  /** After a move, keys keep working even where the destination offers nothing to focus. */
  @computed private get walking() {
    return this.target !== undefined || this.props.shell.steppedRecent !== undefined;
  }

  constructor(props: RecentNavigationStore["props"]) {
    super(props);
    this.reaction(
      () => this.props.shell.activeConversation?.sessionId,
      (active) => {
        if (active !== undefined && active === this.target) this.target = undefined;
        else if (active !== this.props.shell.steppedRecent) this.cancel();
      },
    );
    this.effect(() => {
      if (!this.walking) return;
      const listeners = new AbortController();
      const options = { capture: true, signal: listeners.signal };
      window.addEventListener("keydown", this.onKeyDown, options);
      window.addEventListener("keyup", this.onKeyUp, options);
      window.addEventListener("blur", this.release, options);
      window.addEventListener("pointerdown", this.dropUnopened, options);
      return () => listeners.abort();
    });
    this.effect(() => () => clearTimeout(this.settleTimer));
  }

  /** Moves the highlight one item, stopping at either end. False when there is no list. */
  step(direction: -1 | 1): boolean {
    const recents = this.props.recents();
    if (recents.length === 0) return false;
    const active = this.props.shell.activeConversation?.sessionId;
    const current = this.target ?? active;
    // An unlisted conversation is at -1: the first item is below it and nothing is above.
    const next =
      recents[recents.findIndex((recent) => recent.sessionId === current) + direction]?.sessionId;
    clearTimeout(this.settleTimer);
    this.held = true;
    if (next === undefined) return true;
    if (this.opening && this.opening.sessionId !== active) this.props.cancelOpening();
    this.opening = undefined;
    this.target = next === active ? undefined : next;
    return true;
  }

  /** Every other navigation ends the walk, so its destination is an ordinary visit. */
  cancel() {
    if (this.startingOpen) return;
    clearTimeout(this.settleTimer);
    this.held = false;
    this.opening = undefined;
    this.target = undefined;
    this.props.shell.steppedRecent = undefined;
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    const arrow = event.key === "ArrowUp" || event.key === "ArrowDown";
    const direction = event.target === document.body ? recentStepDirection(event) : undefined;
    // Shift often lifts first; the rest of a held arrow must not select transcript messages.
    if (!(this.held && arrow && event.repeat && !event.shiftKey)) {
      if (!direction || !this.step(direction)) return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") this.release();
  };

  private readonly release = () => {
    this.held = false;
    clearTimeout(this.settleTimer);
    if (this.target !== undefined && this.target !== this.opening?.sessionId)
      this.settleTimer = setTimeout(() => void this.openTarget(), settleMs);
  };

  /** A click before the highlighted item opens is the later choice. */
  private readonly dropUnopened = () => {
    if (this.target !== this.opening?.sessionId) this.target = undefined;
    clearTimeout(this.settleTimer);
  };

  private async openTarget() {
    const { shell } = this.props;
    const recent = this.props.recents().find((item) => item.sessionId === this.target);
    if (!recent) {
      this.target = undefined;
      return;
    }
    const attempt = { sessionId: recent.sessionId };
    this.opening = attempt;
    try {
      shell.stepToRecent(recent.sessionId);
      // Opening announces a navigation synchronously, which must not end its own walk.
      this.startingOpen = true;
      let opened: Promise<boolean | void>;
      try {
        opened = this.props.open(recent);
      } finally {
        this.startingOpen = false;
      }
      await opened;
    } catch (error) {
      if (!this.signal.aborted && this.opening === attempt) this.props.reportError(error);
    } finally {
      if (this.opening === attempt) {
        this.opening = undefined;
        this.target = undefined;
        if (shell.activeConversation?.sessionId !== attempt.sessionId)
          shell.steppedRecent = undefined;
      }
    }
  }
}
