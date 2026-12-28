export function runValidationCommand(
  command: string,
  args: string[],
  options?: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    lane?: "quick" | "focused" | "captureBuild";
    priority?: 0 | 1 | 2;
    label?: string;
  },
): Promise<number>;
