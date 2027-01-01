import { Store, untracked } from "r-state-tree";
import {
  VOICE_LEASE_MS,
  VOICE_REPORT_INTERVAL_MS,
  type VoiceDevice,
  type VoiceModeCurrent,
  type VoiceModeHold,
  type VoiceModeOver,
} from "../../contracts/speech/voice-mode-data";
import type { VoiceExitReason } from "../../contracts/speech/voice-trace";
import type { Client } from "../client/Client";
import {
  forgetVoiceHold,
  rememberVoiceHold,
  voiceHoldBeforeReload,
} from "../lib/voice-hold-memory";
import { otherVoiceDevice, voiceOverMessage } from "../lib/voice-device";

const exitReasons = {
  started: "other-device",
  ended: "ended-elsewhere",
  lost: "device-away",
} satisfies Record<VoiceModeOver["reason"], VoiceExitReason>;

/**
 * Which chat is in voice mode and on which device, as the backend knows it. While it is this one,
 * the Store reports that it is still here and whether the user talks.
 */
export class VoicePresenceStore extends Store<{
  client: Pick<Client["voiceMode"], "hold" | "report" | "end">;
  device: VoiceDevice;
  /** The user talks, or an answer is due or plays. */
  talking(): boolean;
  onError(message: string): void;
}> {
  private current: VoiceModeHold | undefined;
  /** Voice mode of this window. */
  private own: { readonly id: string; over(why: VoiceModeOver): void } | undefined;
  /** It can still be `current` for a moment after it ended here, or after this page reloaded. */
  private lastOwnId = voiceHoldBeforeReload();
  /** When this window last reached the backend. */
  private confirmedAt = 0;

  constructor(props: VoicePresenceStore["props"]) {
    super(props);
    this.effect(() => {
      const { own } = this;
      if (!own) return;
      const report = this.props.talking() ? "talking" : "quiet";
      const send = () => {
        const sentAt = Date.now();
        // The backend has given up too. A device that wakes up must not go on by itself.
        if (sentAt - this.confirmedAt >= VOICE_LEASE_MS) return own.over({ reason: "lost" });
        void this.report(own.id, report).then((reached) => {
          if (reached) this.confirmedAt = Math.max(this.confirmedAt, sentAt);
        });
      };
      // What it confirms must not start it again.
      untracked(send);
      const timer = setInterval(send, VOICE_REPORT_INTERVAL_MS);
      return () => clearInterval(timer);
    });
  }

  private async report(id: string, report: "off" | "quiet" | "talking") {
    try {
      await this.props.client.report({ id, report });
      return true;
    } catch {
      return false;
    }
  }

  private async release(id: string) {
    if (await this.report(id, "off")) forgetVoiceHold(id);
  }

  applyCurrent({ hold }: VoiceModeCurrent) {
    this.current = hold;
    if (hold && !this.own && hold.id === this.lastOwnId) void this.release(hold.id);
  }

  /** Voice mode of this chat that is on somewhere else. */
  elsewhere(sessionId: string) {
    const { current } = this;
    if (!current || this.own || current.id === this.lastOwnId) return undefined;
    if (current.sessionId !== sessionId) return undefined;
    return { id: current.id, device: otherVoiceDevice(current.device, this.props.device) };
  }

  async end(id: string): Promise<void> {
    try {
      await this.props.client.end({ id, by: this.props.device });
    } catch (error) {
      this.props.onError(error instanceof Error ? error.message : String(error));
    }
  }

  /** Voice mode starts here, and ends wherever else it was. Returns how it ends here. */
  hold(sessionId: string, over: (reason: VoiceExitReason, message: string) => void): () => void {
    const { client, device } = this.props;
    const id = crypto.randomUUID();
    const isOver = (why: VoiceModeOver) => {
      if (this.own?.id === id) over(exitReasons[why.reason], voiceOverMessage(why, device));
    };
    this.confirmedAt = Date.now();
    this.lastOwnId = id;
    this.own = { id, over: isOver };
    rememberVoiceHold(id);
    const stop = client.hold({ id, device, sessionId }, isOver);
    return () => {
      stop();
      if (this.own?.id === id) this.own = undefined;
      void this.release(id);
    };
  }
}
