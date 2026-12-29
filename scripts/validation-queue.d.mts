export function runValidationCommand(
  command: string,
  args: string[],
  options?: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    lane?: "quick" | "focused" | "captureBuild";
    priority?: 0 | 1 | 2;
    label?: string;
    memoryHeavy?: boolean;
  },
): Promise<number>;

export function runInherited(
  command: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<number>;

export function validationQueueState(path?: string): {
  capacity: number;
  running: number;
  queued: number;
};
