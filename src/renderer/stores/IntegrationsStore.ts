import { Store, observable } from "r-state-tree";
import type {
  IntegrationPluginInfo,
  UpdateIntegration,
} from "../../contracts/integrations/plugins";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

/** Installed descriptors are available independently of auth and model discovery. */
export class IntegrationsStore extends Store {
  readonly entries: IntegrationPluginInfo[] = observable([]);
  loaded = false;
  saving = false;
  error: ReturnType<typeof describeError> | undefined;
  private revision = 0;

  private get client() {
    return ClientContext.consume(this)!.integrationPlugins;
  }

  /** Only the installed directory determines picker and Settings visibility. Stale presets and bound sessions do not. */
  get hasCustom() {
    return this.loaded && this.entries.some((entry) => !entry.builtin);
  }

  available(id: string) {
    return this.entries.find((entry) => entry.id === id && !entry.error);
  }

  unavailable(id: string | undefined, reported = false) {
    return Boolean(id && id !== "pi" && (this.loaded ? !this.available(id) : reported));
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
