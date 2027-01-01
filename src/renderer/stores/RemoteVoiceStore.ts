import { computed, Store } from "r-state-tree";
import type { VoiceModeState } from "../../contracts/speech/voice-mode-data";
import { normalizeSpeechInputPreferences } from "../../utils/speech-input-settings";
import type { Client } from "../client/Client";
import type { OpusRecorder } from "../dictation/opus-recorder";
import type { Hearing } from "../speech/hearing";
import { createSpeechPlayback, type SpeechPlayback } from "../speech/playback";
import { remoteHearing } from "../speech/remote-hearing";
import type { HostConnection } from "./context/HostConnectionContext";
import type { ConversationModeStoreProps } from "./ConversationModeStore";

/** Bridges a short delay of the network at the start of each answer. */
const LEAD_SECONDS = 0.15;

/**
 * What voice mode needs in the browser app: this device has the microphone and the speaker, the
 * Mac hears, recognizes and speaks. Its settings are those of the desktop app.
 */
export class RemoteVoiceStore extends Store<{
  client: Pick<Client["voiceMode"], "listen" | "recognize" | "speak" | "trace">;
  connection: HostConnection | undefined;
  recorder: OpusRecorder;
  playback?: SpeechPlayback | undefined;
}> {
  private state: VoiceModeState | undefined;
  readonly hearing: Hearing = remoteHearing({
    client: this.props.client,
    connection: this.props.connection,
    recorder: () => this.props.recorder,
    page: this.signal,
  });
  private readonly speaker = createSpeechPlayback({
    leadSeconds: LEAD_SECONDS,
    keepsSpeaker: true,
  });
  readonly speech: ConversationModeStoreProps["speech"] = {
    synthesize: ({ text }, consume, options) => this.props.client.speak(text, consume, options),
    trace: (event) => this.props.client.trace(event),
  };

  get playback(): SpeechPlayback {
    return this.props.playback ?? this.speaker;
  }
  applyState(state: VoiceModeState) {
    this.state = state;
  }
  get settings() {
    return this.state?.speech;
  }
  /** A server without voices has none to offer, so it shows no voice mode at all. */
  get enabled() {
    return this.settings !== undefined && this.state?.settings?.enabled !== false;
  }
  get problem() {
    return this.props.recorder.problem() ?? this.state?.problem;
  }
  get textProcessingMode() {
    return this.state?.settings?.textProcessingMode ?? "raw";
  }
  @computed get values() {
    const settings = this.state?.settings;
    return normalizeSpeechInputPreferences(
      settings && {
        ...settings.tuning,
        interruptions: settings.interruptions,
        shortCommands: settings.shortCommands,
      },
    );
  }
}
