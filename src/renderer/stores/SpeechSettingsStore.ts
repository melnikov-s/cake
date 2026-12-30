import { snapshot, Store } from "r-state-tree";
import type { LocalSpeechEngine } from "../../contracts/speech/local-speech-data";
import type { SpeechOutputSettings } from "../../contracts/speech/speech-output-data";
import type { SpeechOutputCommands } from "../client/Client";
import { voiceDiagnosticReport } from "../speech/diagnostics";

/** Native main owns the voice models and speed. This window owns the projection,
 * transient interaction and snapshotted speech-control visibility preference (last local edit wins). */
export class SpeechSettingsStore extends Store<{
  client: SpeechOutputCommands;
  copyText(text: string): Promise<void>;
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
  /** The engine this Mac should speak with; downloads get it. */
  get preferredModel() {
    return this.localModel?.models[0];
  }
  /** Installed engines that the preferred one replaces, or stands in for until it is there. */
  get olderModels() {
    return this.localModel?.models.slice(1).filter((model) => model.installed) ?? [];
  }
  get voices() {
    return this.settings?.voices;
  }
  /** The chosen voice, unless it is Cake's default or no longer available. */
  get chosenVoice() {
    return this.voices?.voices.find(({ id }) => id === this.voices?.selected);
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
  async selectVoice(voice: string | null): Promise<void> {
    if (this.installing) return;
    await this.mutate(() => this.props.client.selectVoice(voice, { signal: this.signal }));
  }
  async removeVoice(voice: string): Promise<void> {
    if (this.installing) return;
    await this.mutate(() => this.props.client.removeVoice(voice, { signal: this.signal }));
  }
  /** Downloads the chosen voice, or this Mac's best model for Cake's default one. */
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
  async removeLocalModel(engine: LocalSpeechEngine): Promise<void> {
    if (this.installing) return;
    await this.mutate(() => this.props.client.removeLocal(engine, { signal: this.signal }));
  }
  async saveSpeed(): Promise<void> {
    if (this.speedDraft === undefined || this.busy) return;
    const speed = this.speedDraft;
    await this.mutate(() => this.props.client.setSpeed(speed, { signal: this.signal }));
    if (this.error) this.speedDraft = undefined;
  }
}
