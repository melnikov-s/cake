export const electronCapacity: number;
export function electronQueuePath(): string;
export function electronCapturePath(): string;
export interface ElectronQueueState {
  capacity: number;
  /** Slots in use: one per worker of each admitted run. */
  running: number;
  queued: number;
}
export function electronQueueState(
  queuePath?: string,
  validation?: boolean,
  /** Used only when this call creates the queue; a stored capacity wins. */
  capacity?: number,
): ElectronQueueState;
export function setElectronQueueCapacity(
  capacity: number,
  queuePath?: string,
  validation?: boolean,
): ElectronQueueState;
export function isElectronRun(): boolean;
export function queueElectronEntrypoint(options?: {
  timeoutMs?: number;
  /** Most applications the run can use at once. Default 1. */
  workers?: number;
  /** Node arguments of the admitted command. Default: this process's own. */
  args?: string[];
  queuePath?: string;
  unlimited?: boolean;
}): Promise<void>;
export function electronCommandLine(
  argv: string[],
  env: NodeJS.ProcessEnv,
): {
  command: string;
  args: string[];
  options: { timeoutMs?: number; env?: NodeJS.ProcessEnv; temporaryState?: boolean };
};
export function temporaryStateEnv(
  env: NodeJS.ProcessEnv,
  directory: string,
): Record<string, string>;
export interface ElectronQueueEvent {
  type: "queued" | "running" | "result";
  id?: number;
  position?: number;
  code?: number;
  capacity?: number;
  running?: number;
  queued?: number;
  /** Slots this run holds, once running. */
  workers?: number;
}
export function runElectronCommand(
  command: string,
  args: string[],
  options?: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    /** Positive milliseconds, or Infinity for interactive apps. Default 30 minutes. */
    timeoutMs?: number;
    signal?: AbortSignal;
    /** Most applications the run can use at once; it starts with as many as are free. Default 1. */
    workers?: number;
    /** Start at once, whatever the capacity. Needs a `queuePath` of its own. */
    unlimited?: boolean;
    /** Wait ahead of all others. Default: only for what Cake's merge check runs. */
    first?: boolean;
    /** Give Cake a temporary profile and state, except where `env` names them. */
    temporaryState?: boolean;
    /** Isolated database for process tests only; production uses the machine path. */
    queuePath?: string;
    onEvent?: (event: ElectronQueueEvent) => void;
    /** Internal Cake validation policy; shares supervision, not Electron capacity. */
    validation?: {
      priority: number;
      label: string;
      heavy?: boolean;
      lane?: string;
      capacity?: number;
    };
  },
): Promise<number>;
