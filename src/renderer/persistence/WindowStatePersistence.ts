import { onSnapshot, toSnapshot, type Store, type StoreSnapshot } from "r-state-tree";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import type { Client } from "../client/Client";
import { extractSavedDrafts } from "../../contracts/project-sessions/saved-draft-extraction";
import { RootStore } from "../stores/RootStore";
import { withoutSessionForkPreviews } from "./session-fork-preview-snapshot";
import {
  serializeParkedProjectSessions,
  withoutUntouchedProjectSessions,
} from "./project-session-snapshots";

/** Quiet time before a save. */
const SAVE_DELAY_MS = 2_000;
/** The longest a change waits while others keep arriving; also what a crash can lose. */
const MAX_SAVE_DELAY_MS = 5_000;

/** One-way mounted Store snapshot persistence owned by the renderer window. */
export class WindowStatePersistence implements Disposable {
  private root: Store | undefined;
  private unsubscribe: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** When the oldest unsaved change arrived. */
  private changedAt: number | undefined;
  /** The newest state handed to storage. Scrolling and other activity often change nothing in it. */
  private saved: { readonly content: string; readonly save: Promise<void> } | undefined;
  private saveQueue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    private readonly client: Client,
    private readonly reportError: (error: unknown) => void,
    private readonly savedDraftsReady = false,
  ) {}

  observe(root: Store) {
    if (this.unsubscribe) throw new Error("Window State persistence is already observing a Store");
    this.root = root;
    this.unsubscribe = onSnapshot(root, () => this.schedule());
  }

  flush() {
    this.cancelTimer();
    return this.root ? this.enqueue(this.root) : Promise.resolve();
  }

  /** Sends unsaved changes at once: a reloading page cannot wait for earlier saves to finish. */
  saveBeforeUnload() {
    if (!this.timer || !this.root) return;
    this.cancelTimer();
    const { snapshot, content } = this.capture(this.root);
    if (content !== this.saved?.content)
      void this.client.windowState.save(snapshot).catch(() => undefined);
  }

  [Symbol.dispose]() {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.root = undefined;
    this.cancelTimer();
  }

  private cancelTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.changedAt = undefined;
  }

  private schedule() {
    const now = performance.now();
    const changedAt = this.changedAt ?? now;
    this.cancelTimer();
    this.changedAt = changedAt;
    this.timer = setTimeout(
      () => {
        this.cancelTimer();
        if (this.root) void this.enqueue(this.root).catch(() => undefined);
      },
      Math.min(SAVE_DELAY_MS, Math.max(0, changedAt + MAX_SAVE_DELAY_MS - now)),
    );
  }

  private capture(root: Store) {
    // Store snapshots are plain data, but may contain undefined and non-finite numbers.
    // Keep JSON normalization and capture isolation before queueing. Parsing our own JSON
    // needs no further tree validation here; the RPC and storage boundaries still validate.
    const snapshot: StoreSnapshot & JsonValue = JSON.parse(JSON.stringify(toSnapshot(root) ?? {}));
    if (root instanceof RootStore) {
      serializeParkedProjectSessions(snapshot);
      withoutUntouchedProjectSessions(snapshot);
      withoutSessionForkPreviews(
        snapshot,
        root.sessionRegistry.forkPreviewSources,
        root.sessionLayoutStore.history,
      );
    }
    // After migration commits, this window persists only unsent navigation/composer state.
    const windowSnapshot = this.savedDraftsReady
      ? extractSavedDrafts(snapshot).windowSnapshot
      : snapshot;
    return { snapshot: windowSnapshot, content: JSON.stringify(windowSnapshot) };
  }

  private enqueue(root: Store) {
    const { snapshot, content } = this.capture(root);
    if (this.saved?.content === content) return this.saved.save;
    const save = this.saveQueue
      .then(() => {
        if (!this.disposed) return this.client.windowState.save(snapshot);
      })
      .catch((error) => {
        if (this.saved?.save === save) this.saved = undefined;
        if (!this.disposed) this.reportError(error);
        throw error;
      });
    this.saved = { content, save };
    this.saveQueue = save.catch(() => undefined);
    return save;
  }
}
