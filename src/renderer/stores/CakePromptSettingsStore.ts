import { Store } from "r-state-tree";
import type { CakePromptOverrides } from "../../contracts/application/cake-prompt-data";
import type { ApplicationState } from "../../contracts/conversations/session-contract";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

/** Owns editing and persistence for Cake-generated workflow prompts. */
export class CakePromptSettingsStore extends Store {
  get workspaces() {
    return ClientContext.consume(this)!.workspaces;
  }

  prompts: CakePromptOverrides | undefined;
  saving = false;
  postProcessOnSend = false;
  savingPostProcess = false;
  postProcessError: ReturnType<typeof describeError> | undefined;
  error: string | undefined;
  errorDetails: string | undefined;
  errorSection: "voice" | "prompts" = "prompts";
  private saveRevision = 0;
  private saveQueue: Promise<unknown> = Promise.resolve();
  private persistedPrompts: CakePromptOverrides | undefined;
  private applicationRevision = -1;

  applyApplicationState(revision: number, state: ApplicationState) {
    if (revision <= this.applicationRevision) return;
    this.applicationRevision = revision;
    this.postProcessOnSend = state.postProcessPromptsOnSend;
    this.persistedPrompts = state.cakePrompts;
    if (!this.saving) this.prompts = state.cakePrompts;
  }

  async setPostProcessOnSend(enabled: boolean) {
    if (this.savingPostProcess) return;
    this.savingPostProcess = true;
    this.postProcessError = undefined;
    const revision = this.applicationRevision;
    try {
      const state = await this.workspaces.setPostProcessPromptsOnSend(enabled, {
        signal: this.signal,
      });
      if (!this.signal.aborted && revision === this.applicationRevision)
        this.postProcessOnSend = state.postProcessPromptsOnSend;
    } catch (error) {
      if (!this.signal.aborted) this.postProcessError = describeError(error);
    } finally {
      if (!this.signal.aborted) this.savingPostProcess = false;
    }
  }

  update(key: keyof CakePromptOverrides, value: string) {
    if (!this.prompts) return Promise.resolve();
    const prompts = { ...this.prompts };
    if (value.trim()) prompts[key] = value;
    else delete prompts[key];
    return this.save(prompts, key === "dictationCleanup" ? "voice" : "prompts");
  }

  private save(prompts: CakePromptOverrides, section: "voice" | "prompts") {
    const revision = ++this.saveRevision;
    this.prompts = prompts;
    this.saving = true;
    this.error = undefined;
    this.errorDetails = undefined;
    const save = this.saveQueue
      .catch(() => undefined)
      .then(async () => {
        const baseRevision = this.applicationRevision;
        await this.workspaces.setCakePrompts(prompts, { signal: this.signal });
        return baseRevision;
      })
      .then((baseRevision) => {
        if (this.signal.aborted) return;
        if (revision === this.saveRevision && this.applicationRevision > baseRevision)
          this.prompts = this.persistedPrompts;
      })
      .catch((error) => {
        if (this.signal.aborted || revision !== this.saveRevision) return;
        this.prompts = this.persistedPrompts;
        const described = describeError(error);
        this.errorSection = section;
        this.error = described.message;
        this.errorDetails = described.details;
      })
      .finally(() => {
        if (!this.signal.aborted && revision === this.saveRevision) this.saving = false;
      });
    this.saveQueue = save;
    return save;
  }
}
