import { Store } from "r-state-tree";
import {
  isPersonalVoice,
  type DictationVoice,
  type DictationVoiceList,
} from "../../contracts/dictation/dictation-data";
import type { Client } from "../client/Client";
import { encodePcm, type Microphone } from "../dictation/microphone";
import type { SpeechInputSettingsStore } from "./SpeechInputSettingsStore";

const sampleRate = 16_000;

/** The encrypted library owns selection; the window snapshot is only a legacy hint. */
export class DictationVoicesStore extends Store<{
  client: Client["dictation"];
  preferences: SpeechInputSettingsStore;
  microphone: Microphone;
  deviceId(): string;
  routed: boolean;
  pause(): void;
  policyChanging(): void;
  failed(message: string): void;
  beforeRecord(): Promise<void>;
}> {
  voices: readonly DictationVoice[] = [];
  draft: DictationVoice | undefined;
  editing: "record" | "rename" | "delete" | undefined;
  status: "loading" | "ready" | "failed" = "loading";
  private pending: Promise<boolean> | undefined;
  private writing = false;
  get busy() {
    return !!this.pending;
  }
  get personal() {
    return this.voices.filter(isPersonalVoice);
  }
  get others() {
    return this.voices.filter((voice) => !isPersonalVoice(voice));
  }
  get selectableIds() {
    return [...(this.personal.length ? ["me"] : []), ...this.others.map((v) => v.id)];
  }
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
  select(selection: readonly string[] | null, signal = this.signal) {
    if (this.status !== "ready" || this.draft) return Promise.resolve(false);
    return this.update(() => this.props.client.selectVoices({ selection }, { signal }));
  }
  toggle(id: string, checked: boolean) {
    const ids = this.selected ?? [];
    return this.select(checked ? [...ids, id] : ids.filter((value) => value !== id));
  }
  /** A failed read is tried again, so that whoever wants to listen does not need Settings for it. */
  ensureLoaded() {
    if (this.pending) return this.pending;
    return this.status === "ready" ? Promise.resolve(true) : this.refresh();
  }
  refresh() {
    if (this.pending) return this.pending;
    this.status = "loading";
    return this.update(() => this.props.client.listVoices({ signal: this.signal }), false);
  }
  /** The latest library, also after a change in another window. Keeps showing the old one meanwhile. */
  async sync(): Promise<boolean> {
    while (this.pending) await this.pending;
    return this.update(() => this.props.client.listVoices({ signal: this.signal }), false);
  }
  async flush() {
    if (this.writing && this.pending && !(await this.pending))
      throw new Error(this.error ?? "Could not save allowed voices.");
  }
  private update(action: () => Promise<DictationVoiceList>, writing = true) {
    if (this.pending) return Promise.resolve(false);
    this.writing = writing;
    this.error = undefined;
    this.pending = this.applyUpdate(action);
    if (writing) this.props.policyChanging();
    return this.pending;
  }
  private async applyUpdate(action: () => Promise<DictationVoiceList>) {
    try {
      const { voices, selection } = await Promise.resolve().then(action);
      if (this.signal.aborted) return false;
      this.voices = voices;
      // An old or lost window snapshot can look like Everyone. Never infer
      // that grant from a v1 library containing recordings.
      const restored =
        selection === undefined ? (this.selected ?? (voices.length ? [] : null)) : selection;
      this.status = "ready";
      // A capture overlay must also respect the originating window's limits.
      const route = this.props.routed ? this.selected : null;
      this.props.preferences.setDictationVoiceIds(
        route === null
          ? restored
          : route.filter((id) => restored === null || restored.includes(id)),
      );
      return true;
    } catch (error) {
      if (!this.signal.aborted) {
        this.error = error instanceof Error ? error.message : String(error);
        this.status = "failed";
        this.props.failed(this.error);
      }
      return false;
    } finally {
      this.pending = undefined;
      this.writing = false;
    }
  }
  add(personal = true) {
    if (this.busy || this.status !== "ready") return;
    this.props.pause();
    const first = personal && !this.voices.some((v) => v.id === "me");
    this.begin("record", {
      id: first ? "me" : crypto.randomUUID(),
      personal,
      name: personal
        ? this.personal.length
          ? `My voice ${this.personal.length + 1}`
          : "My voice"
        : `Voice ${this.others.length + 1}`,
    });
  }
  setPersonal(voice: DictationVoice, personal: boolean) {
    if (voice.id === "me") return;
    const selection = this.withoutSample(voice);
    return this.update(() =>
      this.props.client.renameVoice({ ...voice, personal, selection }, { signal: this.signal }),
    );
  }
  private withoutSample(voice: DictationVoice) {
    if (!this.selected) return null;
    const last = isPersonalVoice(voice) && this.personal.length === 1;
    return this.selected.filter((id) => (id === "me" ? !last : id !== voice.id));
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
    if (this.status !== "failed") this.error = undefined;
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
    const draft = this.draft;
    const { id } = draft;
    const name = draft.name.trim();
    const options = { signal: this.signal };
    let selection = this.selected;
    if (this.editing === "delete") {
      if (
        !(await this.update(() =>
          this.props.client.deleteVoice({ id, selection: this.withoutSample(draft) }, options),
        ))
      )
        return;
    } else if (this.editing === "rename") {
      if (
        !name ||
        !(await this.update(() =>
          this.props.client.renameVoice({ ...draft, name, selection }, options),
        ))
      )
        return;
    } else {
      const sample = this.readSample?.();
      if (!sample || !name) return;
      const adding = !this.voices.some((v) => v.id === id);
      // Recording another person never opts them into a personal filter.
      if (adding && isPersonalVoice(draft) && !selection?.includes("me"))
        selection = [...(selection ?? []), "me"];
      if (
        !(await this.update(() =>
          this.props.client.enrollVoice({ ...draft, name, selection, samples: [sample] }, options),
        ))
      )
        return;
    }
    this.cancel();
  }
}
