import { Store, effect as reactiveEffect } from "r-state-tree";

/** A short interruption repairs itself, so it is not worth a notice. */
const NOTICE_AFTER_MS = 4_000;
/** After this long the person probably has to do something. */
const UNREACHABLE_AFTER_MS = 60_000;

export type ConnectionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline"
  | "signed-out";

export interface ConnectionNotice {
  readonly message: string;
  readonly signIn?: boolean;
}

/**
 * The one place that knows whether this window reaches Cake, and says so. Views and the composer
 * read it instead of reporting a lost connection themselves.
 */
export class ConnectionStore extends Store<{
  tryNow?(): void;
  confirm?(): void;
}> {
  connected = false;
  everConnected = false;
  online = true;
  signedOut = false;
  /** Cake said that it restarts, so losing it is no problem yet. */
  private restarting = false;
  private elapsed: "short" | "noticeable" | "long" = "short";
  private timers: ReturnType<typeof setTimeout>[] = [];

  constructor(props: ConnectionStore["props"]) {
    super(props);
    this.waitQuietly();
    this.effect(() => () => this.timers.forEach(clearTimeout));
  }

  get status(): ConnectionStatus {
    if (this.connected) return "connected";
    if (this.signedOut) return "signed-out";
    if (!this.online) return "offline";
    return this.everConnected ? "reconnecting" : "connecting";
  }

  get notice(): ConnectionNotice | undefined {
    const { status } = this;
    if (status === "connected") return undefined;
    if (status === "signed-out")
      return { message: "You're signed out. Sign in to continue.", signIn: true };
    if (this.restarting && status === "reconnecting" && this.elapsed !== "long")
      return { message: "Updating Cake…" };
    if (this.elapsed === "short") return undefined;
    if (status === "offline")
      return { message: "You're offline. Cake reconnects when your connection is back." };
    if (this.elapsed === "long")
      return {
        message:
          "Can't reach Cake. Check your connection, and that Cake is running on your computer.",
      };
    return { message: status === "connecting" ? "Connecting…" : "Reconnecting…" };
  }

  connectionChanged(connected: boolean) {
    const changed = connected !== this.connected;
    this.connected = connected;
    if (connected) {
      this.everConnected = true;
      this.signedOut = false;
      this.online = true;
      this.restarting = false;
    }
    if (changed) this.waitQuietly();
  }

  expectRestart(expected: boolean) {
    this.restarting = expected;
  }

  setOnline(online: boolean) {
    this.online = online;
  }

  signInExpired() {
    if (!this.connected) this.signedOut = true;
  }

  /** The page was in the background, where nobody waited. */
  resumed() {
    if (!this.connected) this.waitQuietly();
  }

  /** Tries again without the usual wait. Absent where the user cannot hurry it. */
  get reconnect(): (() => void) | undefined {
    return this.signedOut ? undefined : this.props.tryNow;
  }

  /** A message has to leave now: find out within seconds whether the connection still works. */
  confirm() {
    this.props.confirm?.();
  }

  /** Settles on the next connection, or rejects when the caller stops waiting. */
  whenConnected(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const abort = () => finish(() => reject(signal?.reason));
      const finish = (settle: () => void) => {
        signal?.removeEventListener("abort", abort);
        queueMicrotask(dispose);
        settle();
      };
      const dispose = reactiveEffect(() => {
        if (this.connected) finish(resolve);
      });
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  private waitQuietly() {
    this.timers.forEach(clearTimeout);
    this.elapsed = "short";
    this.timers = this.connected
      ? []
      : [
          setTimeout(() => (this.elapsed = "noticeable"), NOTICE_AFTER_MS),
          setTimeout(() => (this.elapsed = "long"), UNREACHABLE_AFTER_MS),
        ];
  }
}
