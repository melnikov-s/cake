import type { EventEmitter } from "node:events";

/** What the launcher tells the Cake it starts. */
export interface CakeLaunch {
  /** The first start after an update. It has to report that it started. */
  readonly trial: boolean;
  /** What the previous Cake handed over, unread. */
  readonly handoff?: unknown;
  readonly failure?: { readonly message: string; readonly details: string };
}

export interface CakeProcess extends EventEmitter {
  readonly stderr?: EventEmitter | null;
  kill(signal: NodeJS.Signals): unknown;
}

export interface SourceLauncherOptions {
  readonly directory: string;
  readonly spawn: (directory: string, launch: CakeLaunch) => CakeProcess;
  readonly startTimeoutMs?: number;
  readonly exitTimeoutMs?: number;
}

export function superviseCake(options: SourceLauncherOptions): {
  readonly done: Promise<number>;
  stop(signal: NodeJS.Signals): void;
};
