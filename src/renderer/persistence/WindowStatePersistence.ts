import { onSnapshot, toSnapshot, type Store, type StoreSnapshot } from "r-state-tree";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import type { Client } from "../client/Client";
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

export function checkpoint(persistence: WindowStatePersistence | undefined) {
  if (!persistence)
    return Promise.reject(new Error("Window-state saving is disabled for this window."));
  return persistence.flush();
}

interface Checkpoint {
  readonly content: string;
  readonly save: Promise<void>;
  dispatched?: Promise<void>;
}

/** One-way mounted Store snapshot persistence owned by the renderer window. */
export class WindowStatePersistence implements Disposable {
  private root: Store | undefined;
  private unsubscribe: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** When the oldest unsaved change arrived. */
  private changedAt: number | undefined;
  /** Equal checkpoints share a result, but a queued checkpoint hasn't reached main yet. */
  private latest: Checkpoint | undefined;
  private saveQueue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    private readonly client: Client,
    private readonly reportError: (error: unknown) => void,
  ) {}

  observe(root: Store) {
    if (this.disposed) throw new Error("Window-state saving is unavailable.");
    if (this.unsubscribe) throw new Error("Window State persistence is already observing a Store");
    this.root = root;
    this.unsubscribe = onSnapshot(root, () => this.schedule());
  }

  async flush() {
    this.cancelTimer();
    if (!this.root) throw new Error("Window-state saving is unavailable.");
    return this.enqueue(this.root);
  }

  /** Sends unsaved changes at once: a reloading page cannot wait for earlier saves to finish. */
  saveBeforeUnload() {
    if (!this.root || (!this.timer && (!this.latest || this.latest.dispatched))) return;
    this.cancelTimer();
    const { snapshot, content } = this.capture(this.root);
    if (this.latest?.dispatched && content === this.latest.content) return;
    // Main serializes writes. Bypass the renderer queue while IPC is still live.
    const handoff = this.client.windowState.save(snapshot);
    void handoff.catch(() => undefined);
    if (this.latest?.content === content) this.latest.dispatched = handoff;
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
    return { snapshot, content: JSON.stringify(snapshot) };
  }

  private enqueue(root: Store) {
    const { snapshot, content } = this.capture(root);
    if (this.latest?.content === content) return this.latest.save;
    const entry: Checkpoint = {
      content,
      save: this.saveQueue
        .then(() => {
          if (entry.dispatched) return entry.dispatched;
          if (this.disposed) throw new Error("Window closed before the checkpoint was saved.");
          entry.dispatched = this.client.windowState.save(snapshot);
          return entry.dispatched;
        })
        .catch((error) => {
          if (this.latest === entry) this.latest = undefined;
          if (!this.disposed) this.reportError(error);
          throw error;
        }),
    };
    this.latest = entry;
    this.saveQueue = entry.save.catch(() => undefined);
    return entry.save;
  }
}
