import { Store } from "r-state-tree";
import type { DictationVoice, DictationVoiceList } from "../../contracts/dictation/dictation-data";
import type { Client } from "../client/Client";
import { encodePcm, type Microphone } from "../dictation/microphone";
import type { SpeechInputSettingsStore } from "./SpeechInputSettingsStore";

const sampleRate = 16_000;

/** Only IDs belong in window preferences. Audio lives for one explicit recording. */
export class DictationVoicesStore extends Store<{
  client: Client["dictation"];
  preferences: SpeechInputSettingsStore;
  microphone: Microphone;
  deviceId(): string;
  pause(): void;
  beforeRecord(): Promise<void>;
}> {
  voices: readonly DictationVoice[] = [];
  draft: DictationVoice | undefined;
  editing: "record" | "rename" | "delete" | undefined;
  busy = false;
  error: string | undefined;
  // Keep raw audio out of inspectable Store properties as well as snapshots.
  private readSample: (() => string) | undefined;
  private recording: AbortController | undefined;
  private finish: (() => void) | undefined;
  seconds = 0;

  get selected() {
    return this.props.preferences.values.dictationVoiceIds;
  }
  get mode() {
    const ids = this.selected;
    return ids === null
      ? "Everyone"
      : ids.length === 1 && ids[0] === "me"
        ? "Only my voice"
        : "Selected voices";
  }
  get recordingState() {
    return this.finish
      ? "recording"
      : this.recording
        ? "opening"
        : this.readSample
          ? "ready"
          : "idle";
  }
  select(ids: readonly string[] | null) {
    this.props.preferences.setDictationVoiceIds(ids);
  }
  toggle(id: string, checked: boolean) {
    const ids = this.selected ?? [];
    this.select(checked ? [...ids, id] : ids.filter((value) => value !== id));
  }
  async refresh() {
    return this.update(() => this.props.client.listVoices({ signal: this.signal }));
  }
  private async update(action: () => Promise<DictationVoiceList>) {
    if (this.busy) return false;
    this.busy = true;
    this.error = undefined;
    try {
      const { voices } = await action();
      if (this.signal.aborted) return false;
      this.voices = voices;
      return true;
    } catch (error) {
      if (!this.signal.aborted) this.error = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      this.busy = false;
    }
  }
  async add() {
    this.props.pause();
    if (!(await this.refresh())) return;
    const first = !this.voices.some((v) => v.id === "me");
    this.begin("record", {
      id: first ? "me" : crypto.randomUUID(),
      name: first ? "My voice" : `Voice ${this.voices.length + 1}`,
    });
  }
  begin(editing: "record" | "rename" | "delete", voice: DictationVoice) {
    this.cancel();
    this.editing = editing;
    this.draft = voice;
  }
  cancel() {
    this.stopDevice();
    this.readSample = undefined;
    this.draft = undefined;
    this.editing = undefined;
    this.error = undefined;
  }
  private stopDevice() {
    this.recording?.abort();
    this.recording = undefined;
    this.finish = undefined;
    this.seconds = 0;
  }
  stop() {
    this.finish?.();
  }
  async record() {
    if (this.editing !== "record" || this.recording) return;
    this.error = undefined;
    this.readSample = undefined;
    const controller = new AbortController();
    this.recording = controller;
    const signal = AbortSignal.any([controller.signal, this.signal]);
    const chunks: Float32Array[] = [];
    let count = 0;
    const finish = () => {
      if (signal.aborted) return;
      this.stopDevice();
      if (count < 2 * sampleRate) this.error = "Speak for at least 2 seconds, then stop.";
      else {
        const sample = encodePcm(chunks);
        this.readSample = () => sample;
      }
    };
    try {
      await this.props.beforeRecord();
      if (signal.aborted) return;
      await this.props.microphone.open(
        (chunk) => {
          if (signal.aborted) return;
          const audio = chunk.subarray(0, 8 * sampleRate - count);
          chunks.push(audio);
          count += audio.length;
          this.seconds = Math.floor((count * 10) / sampleRate) / 10;
          if (count === 8 * sampleRate) finish();
        },
        signal,
        this.props.deviceId(),
        () => {
          if (signal.aborted) return;
          this.stopDevice();
          this.error = "Microphone disconnected. Check the selected microphone and try again.";
        },
      );
      if (!signal.aborted) this.finish = finish;
    } catch (error) {
      if (signal.aborted) return;
      this.stopDevice();
      this.error = error instanceof Error ? error.message : String(error);
    }
  }
  async save() {
    if (!this.draft || !this.editing) return;
    const { id } = this.draft;
    const name = this.draft.name.trim();
    const options = { signal: this.signal };
    if (this.editing === "delete") {
      if (!(await this.update(() => this.props.client.deleteVoice({ id }, options)))) return;
      if (this.selected?.includes(id)) this.toggle(id, false);
    } else if (this.editing === "rename") {
      if (!name || !(await this.update(() => this.props.client.renameVoice({ id, name }, options))))
        return;
    } else {
      const sample = this.readSample?.();
      if (!sample || !name) return;
      const adding = !this.voices.some((v) => v.id === id);
      if (
        !(await this.update(() =>
          this.props.client.enrollVoice({ id, name, samples: [sample] }, options),
        ))
      )
        return;
      if (adding && !this.selected?.includes(id)) this.toggle(id, true);
    }
    this.cancel();
  }
}
