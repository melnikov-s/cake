import { mergeCheckProcess } from "./electron-process-cleanup.mjs";
import { validationQueueState } from "./validation-queue.mjs";

/**
 * How many workers a test run starts. The validation queue lets three heavy jobs share a Mac with
 * 10 cores and 16 GB. A run that starts as the only one, or in Cake's merge check, gets three
 * workers, which peak at 3.4 GB in the app tests and 4.4 GB in the integration tests. One that
 * joins others gets `shared`. CI runners have fewer cores.
 */
export function testWorkers(
  shared: number,
  { ci = Boolean(process.env.CI), queuePath }: { ci?: boolean; queuePath?: string } = {},
) {
  if (ci) return 1;
  if (mergeCheckProcess()) return 3;
  try {
    // This run has a slot itself.
    return validationQueueState(queuePath).running > 1 ? shared : 3;
  } catch {
    // An exported copy without Git has no queue to ask.
    return shared;
  }
}
