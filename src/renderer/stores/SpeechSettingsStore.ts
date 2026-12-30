import { snapshot, Store } from "r-state-tree";
import type { SpeechOutputSettings } from "../../contracts/speech/speech-output-data";
import type { SpeechOutputCommands } from "../client/Client";
import { voiceDiagnosticReport } from "../speech/diagnostics";
import type { SpeechPlayback } from "../speech/playback";

interface VoiceChoice {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  /** It can speak now. */
  readonly ready: boolean;
}

/** Native main owns the voice models and speed. This window owns the projection,
 * transient interaction and snapshotted speech-control visibility preference (last local edit wins). */
export class SpeechSettingsStore extends Store<{
  client: SpeechOutputCommands;
  copyText(text: string): Promise<void>;
  createPlayback(): SpeechPlayback;
}> {
  @snapshot enabled = true;
  settings: SpeechOutputSettings | undefined;
  speedDraft: number | undefined;
  get speed(): number {
    return this.speedDraft ?? this.settings?.speed ?? 1;
  }
  busy = false;
  error: string | undefined;
  diagnosticsCopyStatus: "idle" | "copying" | "copied" | "failed" = "idle";
  async copyDiagnostics(): Promise<void> {
    if (this.diagnosticsCopyStatus === "copying" || this.signal.aborted) return;
    this.diagnosticsCopyStatus = "copying";
    try {
      await this.props.copyText(voiceDiagnosticReport());
      if (!this.signal.aborted) this.diagnosticsCopyStatus = "copied";
    } catch {
      if (!this.signal.aborted) this.diagnosticsCopyStatus = "failed";
    }
  }
  downloading = false;
  private download: AbortController | undefined;
  get localModel() {
    return this.settings?.localModel;
  }
  get voices() {
    return this.settings?.voices;
  }
  /** The chosen voice of an integration, unless it is no longer available. */
  get chosenVoice() {
    return this.voices?.voices.find(({ id }) => id === this.voices?.selected);
  }
  /** What the user chose: one of Cake's own voices or one of an integration. */
  get voiceId() {
    return this.voices?.selected ?? this.localModel?.voice;
  }
  /** Every voice to choose from, under the headings of the picker. */
  get voiceGroups() {
    const local = this.localModel;
    const groups = new Map<string, VoiceChoice[]>();
    const add = (group: string, voice: VoiceChoice) =>
      groups.set(group, [...(groups.get(group) ?? []), voice]);
    for (const { id, name, group, description } of local?.voices ?? [])
      add(group, { id, name, description, ready: local?.model?.installed === true });
    for (const { id, name, integration, language, installed, unavailable } of this.voices?.voices ??
      [])
      add(integration, {
        id,
        name,
        ...(language && { description: language }),
        ready: installed && !unavailable,
      });
    return [...groups].map(([name, voices]) => ({ name, voices }));
  }
  get installing(): boolean {
    return (
      this.downloading ||
      this.localModel?.installing === true ||
      this.voices?.downloading !== undefined
    );
  }
  get canCancelDownload(): boolean {
    return this.download !== undefined;
  }
  constructor(props: SpeechSettingsStore["props"]) {
    super(props);
    this.effect(() => () => {
      this.download?.abort();
    });
  }
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }
  applySettings(settings: SpeechOutputSettings): void {
    if (settings.speed === this.speedDraft) this.speedDraft = undefined;
    this.settings = settings;
  }
  /** A change can finish before the observed settings show it, and its caller reads them next. */
  private async refresh(): Promise<void> {
    const settings = await this.props.client.getSettings({ signal: this.signal });
    if (!this.signal.aborted) this.applySettings(settings);
  }
  private async mutate(operation: () => Promise<void>): Promise<void> {
    if (this.busy || this.signal.aborted) return;
    this.busy = true;
    this.error = undefined;
    try {
      await operation();
      await this.refresh();
    } catch (error) {
      if (!this.signal.aborted)
        this.error = error instanceof Error ? error.message : "Speech settings could not be saved";
    } finally {
      this.busy = false;
    }
  }
  /** The voice that speaks its example, or is about to. */
  previewing: string | undefined;
  private preview: AbortController | undefined;
  async previewVoice({ id, name }: { readonly id: string; readonly name: string }): Promise<void> {
    this.stopPreview();
    if (this.signal.aborted) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([this.signal, controller.signal]);
    const playback = this.props.createPlayback();
    this.preview = controller;
    this.previewing = id;
    this.error = undefined;
    try {
      await playback.start(signal);
      await this.props.client.synthesize(
        { text: `Hello, I'm ${name}, and this is how I read your replies.`, voice: id },
        (audio) => playback.enqueue(audio, signal),
        { signal },
      );
      await playback.drain(signal);
    } catch (error) {
      if (!signal.aborted)
        this.error = error instanceof Error ? error.message : "The voice could not speak";
    } finally {
      playback.stop();
      if (this.preview === controller) this.stopPreview();
    }
  }
  stopPreview(): void {
    this.preview?.abort();
    this.preview = undefined;
    this.previewing = undefined;
  }
  async selectVoice(voice: string | null): Promise<void> {
    if (this.installing) return;
    await this.mutate(() => this.props.client.selectVoice(voice, { signal: this.signal }));
  }
  async removeVoice(voice: string): Promise<void> {
    if (this.installing) return;
    await this.mutate(() => this.props.client.removeVoice(voice, { signal: this.signal }));
  }
  /** Downloads the chosen voice of an integration, or the model of Cake's own voices. */
  async downloadVoice(): Promise<void> {
    const voice = this.voices?.selected ?? null;
    if (this.installing || this.signal.aborted) return;
    const controller = new AbortController();
    this.download = controller;
    this.downloading = true;
    this.error = undefined;
    try {
      const options = { signal: AbortSignal.any([this.signal, controller.signal]) };
      await (voice === null
        ? this.props.client.installLocal(options)
        : this.props.client.downloadVoice(voice, options));
      await this.refresh();
    } catch (error) {
      if (!this.signal.aborted && !controller.signal.aborted)
        this.error = error instanceof Error ? error.message : "Could not download the voice";
    } finally {
      this.download = undefined;
      this.downloading = false;
    }
  }
  cancelDownload(): void {
    this.download?.abort();
  }
  async removeLocalModel(): Promise<void> {
    if (this.installing) return;
    await this.mutate(() => this.props.client.removeLocal({ signal: this.signal }));
  }
  async removeOldDownloads(): Promise<void> {
    if (this.installing) return;
    await this.mutate(() => this.props.client.removeOldDownloads({ signal: this.signal }));
  }
  async saveSpeed(): Promise<void> {
    if (this.speedDraft === undefined || this.busy) return;
    const speed = this.speedDraft;
    await this.mutate(() => this.props.client.setSpeed(speed, { signal: this.signal }));
    if (this.error) this.speedDraft = undefined;
  }
}
