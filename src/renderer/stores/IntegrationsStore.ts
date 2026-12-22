import { Store, observable } from "r-state-tree";
import type {
  IntegrationPluginInfo,
  SetIntegrationEnabled,
  UpdateIntegration,
} from "../../contracts/integrations/plugins";
import type { IntegrationIcon, IntegrationIdentity } from "../../contracts/integrations/icons";
import { chooseIconImage } from "../lib/choose-icon-image";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

/** Built-in and installed descriptors are available independently of auth and model discovery. */
export class IntegrationsStore extends Store {
  readonly entries: IntegrationPluginInfo[] = observable([]);
  loaded = false;
  saving = false;
  error: ReturnType<typeof describeError> | undefined;
  private revision = 0;

  private get client() {
    return ClientContext.consume(this)!.integrationPlugins;
  }

  private pending: Promise<void> | undefined;

  /** An integration besides Pi is in use, so pickers and Settings name owners. Only this
   * directory decides that; stale presets, bound sessions and turned-off built-ins do not. */
  get hasCustom() {
    return (
      this.loaded && this.entries.some((entry) => entry.id !== "pi" && entry.enabled !== false)
    );
  }

  /** Settings has something to manage besides Pi, including a built-in that is off. */
  get manageable() {
    return this.loaded && this.entries.some((entry) => entry.id !== "pi");
  }

  /** Turned on and healthy: these can own new sessions. */
  get selectable() {
    return this.entries.filter((entry) => !entry.error && entry.enabled !== false);
  }

  available(id: string) {
    return this.selectable.find((entry) => entry.id === id);
  }

  /** Its name, whether or not it can run. An installed one that failed to load has only an ID. */
  nameOf(id: string) {
    return this.entries.find((entry) => entry.id === id)?.name ?? id;
  }

  /** What IntegrationIcon shows for it, or undefined for Pi. Nothing until the first listing, so
   * a stand-in never flashes; after that, a removed integration still has its ID and a plug. */
  identity(id: string | undefined): IntegrationIdentity | undefined {
    if (!id || id === "pi" || !(this.loaded || this.error)) return undefined;
    return this.entries.find((entry) => entry.id === id) ?? { name: id };
  }

  /** The program its sessions run on, for the model button. */
  agentOf(id: string) {
    return this.entries.find((entry) => entry.id === id)?.agentName ?? this.nameOf(id);
  }

  /** A built-in integration the user has not turned on. */
  turnedOff(id: string | undefined) {
    return this.entries.find((entry) => entry.id === id && entry.enabled === false);
  }

  /** Why it cannot run sessions now. */
  unavailableReason(id: string) {
    const off = this.turnedOff(id);
    return off
      ? `${off.name} is turned off. Turn it on in Settings → Integrations.`
      : `${this.nameOf(id)} is unavailable.`;
  }

  /** Its sessions can be read although they cannot run. */
  readable(id: string | undefined) {
    return this.entries.find((entry) => entry.id === id && entry.readable === true);
  }

  unavailable(id: string | undefined, reported = false) {
    return Boolean(id && id !== "pi" && (this.loaded ? !this.available(id) : reported));
  }

  /** Many rows can ask at once. A failed listing waits for the next change or Settings visit. */
  ensureLoaded(): Promise<void> {
    if (this.loaded || this.error) return Promise.resolve();
    return (this.pending ??= this.load().finally(() => {
      this.pending = undefined;
    }));
  }

  async load() {
    const revision = ++this.revision;
    if (!this.saving) this.error = undefined;
    try {
      const entries = await this.client.list({}, { signal: this.signal });
      if (revision === this.revision && !this.signal.aborted) this.accept(entries);
    } catch (error) {
      if (revision === this.revision && !this.signal.aborted) this.error = describeError(error);
    }
  }

  /** Install a path or remove an ID. */
  change(input: { path: string } | { id: string }) {
    return this.mutate((options) =>
      "path" in input ? this.client.install(input, options) : this.client.remove(input, options),
    );
  }

  /** Swap an installed integration in place; `path` defaults to its recorded source. */
  update(input: UpdateIntegration) {
    return this.mutate((options) => this.client.update(input, options));
  }

  /** Turn a built-in integration on or off. */
  setEnabled(input: SetIntegrationEnabled) {
    return this.mutate((options) => this.client.setEnabled(input, options));
  }

  /** Mark its sessions with a Cake icon or an image; `null` returns to its own icon. */
  setIcon(id: string, icon: IntegrationIcon | null) {
    return this.mutate((options) => this.client.setIcon({ id, icon }, options));
  }

  /** Ask for an image file. */
  async chooseIconImage(id: string) {
    if (this.saving) return false;
    this.error = undefined;
    try {
      const icon = await chooseIconImage(ClientContext.consume(this)!.filesystem, this.signal);
      return icon !== undefined && !this.signal.aborted && (await this.setIcon(id, icon));
    } catch (error) {
      if (!this.signal.aborted) this.error = describeError(error);
      return false;
    }
  }

  private async mutate(
    request: (options: { signal: AbortSignal }) => Promise<readonly IntegrationPluginInfo[]>,
  ) {
    if (this.saving) return false;
    this.saving = true;
    this.error = undefined;
    try {
      // Approval is an initiating-window request from the backend, never a renderer flag.
      const entries = await request({ signal: this.signal });
      if (this.signal.aborted) return false;
      ++this.revision;
      this.accept(entries);
      return true;
    } catch (error) {
      if (!this.signal.aborted) this.error = describeError(error);
      return false;
    } finally {
      if (!this.signal.aborted) this.saving = false;
    }
  }

  private accept(entries: readonly IntegrationPluginInfo[]) {
    this.entries.splice(0, this.entries.length, ...entries);
    this.loaded = true;
  }
}
