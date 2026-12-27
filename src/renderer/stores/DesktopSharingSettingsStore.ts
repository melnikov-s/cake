import { child, createStore, Store } from "r-state-tree";
import {
  decodeDesktopSharingInput,
  decodeDesktopSharingPreferences,
  type DesktopSharingPreferences,
  type DesktopSharingState,
} from "../../contracts/desktop/desktop-sharing-data";
import {
  requiresSignIn,
  signInRisks,
  type SignInRisk,
} from "../../contracts/desktop/sign-in-protection";
import { ClientContext } from "./context/ClientContext";
import { describeError } from "../lib/error-details";
import { PasskeySettingsStore } from "./PasskeySettingsStore";

/** Device-local preferences are main-owned; only drafts and listener activity are transient. */
export class DesktopSharingSettingsStore extends Store {
  state: DesktopSharingState | undefined;
  bind = "127.0.0.1";
  port = "4317";
  publicOrigin = "";
  googleEnabled = false;
  addressSetupOpen = false;
  googleSetupOpen = false;
  googleClientId = "";
  allowedEmails = "";
  busy = false;
  saving = false;
  error: string | undefined;
  /** What the owner is asked to confirm, with the exact settings it applies to. */
  confirming:
    | {
        readonly risks: ReadonlyArray<SignInRisk>;
        readonly action: "save" | "enable";
        readonly preferences: DesktopSharingPreferences;
      }
    | undefined;
  private editRevision = 0;
  private pendingSaves = 0;
  private dirty = false;

  private hydrate(preferences: DesktopSharingPreferences) {
    this.bind = preferences.bind;
    this.port = String(preferences.port);
    this.publicOrigin = preferences.publicOrigin ?? "";
    this.googleEnabled = preferences.google !== undefined;
    this.googleClientId = preferences.google?.clientId ?? "";
    this.allowedEmails = preferences.google?.allowedEmails.join("\n") ?? "";
  }
  @child get passkeys(): PasskeySettingsStore {
    return createStore(PasskeySettingsStore);
  }
  apply(state: DesktopSharingState) {
    this.state = state;
    if (!this.busy && !this.saving && !this.dirty) this.hydrate(state.preferences);
  }
  get enabled() {
    return this.state?.status === "serving";
  }
  get withoutSignIn() {
    return this.enabled && !!this.state && !requiresSignIn(this.state.preferences);
  }
  /** The address is protected, but nothing is set up that could sign in there. */
  get nobodyCanSignIn() {
    const preferences = this.state?.preferences;
    return (
      preferences !== undefined &&
      requiresSignIn(preferences) &&
      !preferences.google &&
      this.passkeys.state !== undefined &&
      this.passkeys.working.length === 0
    );
  }
  /** What the owner has to confirm before these settings replace the saved ones. */
  risks(next: DesktopSharingPreferences) {
    return this.state
      ? signInRisks(this.state.preferences, next, this.passkeys.working.length > 0)
      : [];
  }
  /** Changed fields that wait for the owner, because saving them changes who can sign in. */
  get awaitsOwner() {
    const draft = this.dirty ? this.draft() : undefined;
    return (
      draft?._tag === "Success" &&
      this.risks(draft.success).some(({ kind }) => kind !== "accounts" && kind !== "client")
    );
  }
  /** Only advertise a URL another device can use; the listener URL stays main-owned. */
  get qrUrl() {
    if (!this.enabled || this.pending || !this.state?.url) return undefined;
    try {
      const url = new URL(this.state.url);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.hostname === "localhost" ||
        url.hostname.startsWith("127.") ||
        url.hostname === "[::1]"
      )
        return undefined;
      return this.state.url;
    } catch {
      return undefined;
    }
  }
  get pending() {
    return (
      this.busy ||
      !this.state ||
      this.state.status === "starting" ||
      this.state.status === "stopping"
    );
  }
  setBind(value: string) {
    if (this.enabled || this.pending) return;
    this.bind = value;
    void this.savePreferences();
  }
  setPort(value: string) {
    if (this.enabled || this.pending) return;
    this.port = value;
    void this.savePreferences();
  }
  setPublicOrigin(value: string) {
    if (this.enabled || this.pending) return;
    this.publicOrigin = value;
    void this.savePreferences();
  }
  toggleAddressSetup() {
    this.addressSetupOpen = !this.addressSetupOpen;
  }
  toggleGoogleSetup() {
    this.googleSetupOpen = !this.googleSetupOpen;
  }
  setGoogleEnabled(value: boolean) {
    if (this.enabled || this.pending) return;
    this.googleEnabled = value;
    this.markLocalEdit();
  }
  setGoogleClientId(value: string) {
    if (this.enabled || this.pending) return;
    this.googleClientId = value;
    this.markLocalEdit();
  }
  /** A save already in flight must not rehydrate over a newer unsaved local edit. */
  private markLocalEdit() {
    ++this.editRevision;
    this.dirty = true;
  }
  setAllowedEmails(value: string) {
    this.allowedEmails = value;
    this.markLocalEdit();
  }
  /** The owner's own Save button, for what is not saved while typing. */
  async save() {
    const draft = this.draft();
    if (draft._tag === "Failure") {
      this.error = draft.failure.message;
      return;
    }
    if (!this.askOwner("save", draft.success)) await this.savePreferences();
  }
  /** The owner's own switch: asks first when it would let more people in. */
  async toggle(enabled: boolean) {
    if (this.pending) return;
    const draft = enabled ? this.draft() : undefined;
    if (draft?._tag === "Success" && this.askOwner("enable", draft.success)) return;
    await this.configure(enabled);
  }
  private askOwner(action: "save" | "enable", preferences: DesktopSharingPreferences) {
    const risks = this.risks(preferences);
    this.confirming = risks.length ? { risks, action, preferences } : undefined;
    return risks.length > 0;
  }
  cancelConfirmation() {
    this.confirming = undefined;
  }
  async confirm() {
    const confirmed = this.confirming;
    if (!confirmed || this.pending) return;
    this.confirming = undefined;
    if (confirmed.action === "enable") await this.configure(true, confirmed.preferences, true);
    else await this.savePreferences(confirmed.preferences);
  }
  private draft() {
    const preferences: DesktopSharingPreferences = {
      bind: this.bind.trim(),
      port: /^\d+$/.test(this.port) ? Number(this.port) : Number.NaN,
    };
    if (this.publicOrigin.trim())
      Object.assign(preferences, { publicOrigin: this.publicOrigin.trim() });
    if (this.googleEnabled) {
      Object.assign(preferences, {
        google: {
          clientId: this.googleClientId.trim(),
          allowedEmails: [
            ...new Set(
              this.allowedEmails
                .split(/[\n,]/)
                .map((email) => email.trim().toLowerCase())
                .filter(Boolean),
            ),
          ],
        },
      });
    }
    return decodeDesktopSharingPreferences(preferences);
  }
  private async savePreferences(confirmed?: DesktopSharingPreferences) {
    const edit = ++this.editRevision;
    this.dirty = true;
    const draft = this.draft();
    // Incomplete text, or a change to who may sign in, is a draft until the owner saves it.
    const preferences = confirmed ?? (draft._tag === "Success" ? draft.success : undefined);
    if (!preferences) return;
    if (!confirmed && this.risks(preferences).length) return;
    ++this.pendingSaves;
    this.saving = true;
    this.error = undefined;
    try {
      // Dispatch immediately, without a renderer debounce/queue that could be lost on close.
      // Main serializes and finishes accepted writes independently of request cancellation.
      const state = await ClientContext.consume(this)!.desktopSharing.updatePreferences(
        { ...preferences, ...(confirmed ? { ownerConfirmed: true } : null) },
        { signal: this.signal },
      );
      if (!this.signal.aborted && edit === this.editRevision) {
        this.state = state;
        this.dirty = false;
        this.hydrate(state.preferences);
      }
    } catch (error) {
      if (!this.signal.aborted && edit === this.editRevision)
        this.error = describeError(error).message;
    } finally {
      --this.pendingSaves;
      if (!this.signal.aborted) this.saving = this.pendingSaves > 0;
    }
  }
  async configure(
    enabled: boolean,
    preferences?: DesktopSharingPreferences,
    ownerConfirmed = false,
  ) {
    if (this.pending) return;
    if (preferences) this.hydrate(preferences);
    ++this.editRevision;
    this.busy = true;
    this.error = undefined;
    try {
      if (enabled && !/^\d+$/.test(this.port))
        throw new Error("Port must be an integer from 0 to 65535.");
      const draft = enabled ? this.draft() : undefined;
      if (draft?._tag === "Failure") throw new Error(draft.failure.message);
      // Switching off must remain possible even with an incomplete local draft.
      const preferences = draft?._tag === "Success" ? draft.success : this.state?.preferences;
      if (!preferences)
        throw new Error("Complete the connection and Google sign-in settings first.");
      const decoded = decodeDesktopSharingInput({ ...preferences, enabled });
      if (decoded._tag === "Failure") throw new Error(decoded.failure.message);
      const state = await ClientContext.consume(this)!.desktopSharing.configure(
        { ...decoded.success, ...(ownerConfirmed ? { ownerConfirmed } : null) },
        { signal: this.signal },
      );
      if (!this.signal.aborted) {
        this.state = state;
        this.dirty = false;
        this.hydrate(state.preferences);
      }
      return state;
    } catch (error) {
      if (!this.signal.aborted) this.error = describeError(error).message;
    } finally {
      if (!this.signal.aborted) {
        this.busy = false;
        this.saving = this.pendingSaves > 0;
      }
    }
  }
}
