import { Store, untracked } from "r-state-tree";
import type { SessionChatConfiguration } from "../../contracts/conversations/conversation-data";
import { compareScheduledMessages } from "../../contracts/scheduled-messages/scheduled-message-data";
import { waitingLabel, waitingStatus, type WaitingMessage } from "../lib/waiting-message";

export interface ScheduledMessageCapabilities {
  messages(): readonly WaitingMessage[];
  /** What the user calls a model. */
  modelName?(model: SessionChatConfiguration): string | undefined;
  cancel?(id: string): Promise<void>;
}

/** Owns scheduled-message countdown presentation, disclosure, cancellation state, and its timer
 * resource. Scheduled items sit below steering and queued items in the pending list. */
export class ScheduledMessageInteractionStore extends Store<{
  capabilities?: ScheduledMessageCapabilities;
}> {
  error: string | undefined;
  /** The user's explicit disclosure choice; undefined follows the default. */
  private expandedChoice: boolean | undefined;
  now = Date.now();
  private tickInterval: ReturnType<typeof setInterval> | undefined;

  constructor(props: ScheduledMessageInteractionStore["props"]) {
    super(props);
    untracked(() => this.updateTick((this.props.capabilities?.messages().length ?? 0) > 0));
    this.reaction(
      () => (this.props.capabilities?.messages().length ?? 0) > 0,
      (active) => this.updateTick(active),
    );
    this.effect(() => () => this.stopTick());
  }

  /** Soonest first, then what waits for an event. */
  get messages(): readonly WaitingMessage[] {
    return (this.props.capabilities?.messages() ?? []).toSorted(compareScheduledMessages);
  }

  get repeatingCount() {
    return this.messages.filter(
      (message) => message.repeatEverySeconds !== undefined || message.trigger?.repeat,
    ).length;
  }

  modelName({ model }: WaitingMessage) {
    return (
      model &&
      (this.props.capabilities?.modelName?.(model) ?? (model.modelId || model.integration || "Pi"))
    );
  }

  label(message: WaitingMessage) {
    return waitingLabel(message, this.modelName(message));
  }

  status(message: WaitingMessage) {
    return waitingStatus(message, this.now);
  }

  /** Expanded by default only when no steering or queued items compete for the space. */
  isExpanded(othersPending: boolean) {
    return this.expandedChoice ?? !othersPending;
  }

  toggleExpanded(othersPending: boolean) {
    this.expandedChoice = !this.isExpanded(othersPending);
  }

  get canCancel() {
    return Boolean(this.props.capabilities?.cancel);
  }

  async cancel(id: string) {
    const cancel = this.props.capabilities?.cancel;
    if (!cancel) return;
    this.error = undefined;
    try {
      await cancel(id);
    } catch (error) {
      if (!this.signal.aborted) this.error = error instanceof Error ? error.message : String(error);
    }
  }

  private updateTick(active: boolean) {
    if (!active) {
      this.stopTick();
      return;
    }
    if (this.tickInterval !== undefined) return;
    this.now = Date.now();
    this.tickInterval = setInterval(() => {
      this.now = Date.now();
    }, 1_000);
  }

  private stopTick() {
    if (this.tickInterval === undefined) return;
    clearInterval(this.tickInterval);
    this.tickInterval = undefined;
  }
}
