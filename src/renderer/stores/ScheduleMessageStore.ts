import { Store } from "r-state-tree";
import { modelPresetConfiguration } from "../../contracts/model-presets/cake-model-selection";
import type { ModelPreset } from "../../contracts/conversations/session-contract";
import type { ScheduleMessageInput } from "../../contracts/scheduled-messages/scheduled-message-data";
import { isCompleteCondition, type TriggerCondition } from "../../contracts/triggers/trigger-data";
import { parseScheduledMessage } from "../../utils/scheduled-message-time";
import { ClientContext } from "./context/ClientContext";

export interface ScheduleMessageDraft {
  text: string;
  /** Empty keeps the chat's current model. */
  presetId: string;
  sendAt: string;
  /** Waits for this instead of the time. */
  condition?: TriggerCondition | undefined;
  repeat: boolean;
  until?: string | undefined;
}

/** Sets a message for later from its chat: directly from `/schedule`, or in a dialog. */
export class ScheduleMessageStore extends Store<{
  sessionId: string;
  /** Where a check of this chat runs unless the user names another folder. */
  directory(): string | undefined;
  /** The models this chat can change to. */
  presets(): readonly ModelPreset[];
}> {
  draft: ScheduleMessageDraft | undefined;
  saving = false;
  error: string | undefined;

  private get client() {
    return ClientContext.consume(this)!;
  }

  get sessionId() {
    return this.props.sessionId;
  }

  get directory() {
    return this.props.directory();
  }

  get presets() {
    return this.props.presets();
  }

  /** `/schedule 10m Check the build` is set at once. Without arguments, the dialog asks. */
  async command(args: string) {
    if (!args.trim()) {
      this.open();
      return true;
    }
    const { text, sendAt } = parseScheduledMessage(args);
    return this.schedule({ text, sendAt });
  }

  open() {
    this.error = undefined;
    this.draft = {
      text: "",
      presetId: "",
      sendAt: new Date(Date.now() + 3_600_000).toISOString(),
      repeat: false,
    };
  }

  close() {
    if (!this.saving) this.draft = undefined;
  }

  patch(patch: Partial<ScheduleMessageDraft>) {
    if (this.draft && !this.saving) this.draft = { ...this.draft, ...patch };
  }

  get canSubmit() {
    const { draft } = this;
    return Boolean(
      draft &&
      !this.saving &&
      (draft.text.trim() || draft.presetId) &&
      (!draft.condition || isCompleteCondition(draft.condition)),
    );
  }

  async submit() {
    const { draft } = this;
    if (!draft || !this.canSubmit) return;
    const { condition, until } = draft;
    const text = draft.text.trim();
    const preset = this.presets.find(({ id }) => id === draft.presetId);
    this.saving = true;
    this.error = undefined;
    try {
      const scheduled = await this.schedule({
        ...(text ? { text } : null),
        ...(preset ? { model: modelPresetConfiguration(preset) } : null),
        ...(condition
          ? {
              condition,
              ...(draft.repeat ? { repeat: true } : null),
              ...(until === undefined ? null : { until }),
            }
          : { sendAt: draft.sendAt }),
      });
      if (scheduled) this.draft = undefined;
    } catch (error) {
      if (!this.signal.aborted) this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (!this.signal.aborted) this.saving = false;
    }
  }

  private async schedule(input: Omit<ScheduleMessageInput, "targetSessionId">) {
    await this.client.scheduledMessages.schedule(
      { targetSessionId: this.sessionId, ...input, createdBySessionId: this.sessionId },
      { signal: this.signal },
    );
    return !this.signal.aborted;
  }
}
