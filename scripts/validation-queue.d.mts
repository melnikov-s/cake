type SideLane = "typecheck" | "tsc" | "light" | "focused" | "captureBuild";

export function runValidationCommand(
  command: string,
  args: string[],
  options?: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    lane?: SideLane;
    priority?: 0 | 1 | 2;
    /** Takes one of the few places for heavy jobs. Only counts in the main lane. */
    heavy?: boolean;
    label?: string;
  },
): Promise<number>;

export function runInherited(
  command: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<number>;

interface QueueState {
  capacity: number;
  running: number;
  queued: number;
}
export function validationQueueState(path?: string): QueueState;
export function sideQueueState(lane: SideLane, path?: string): QueueState;
