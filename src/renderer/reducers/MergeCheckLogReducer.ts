import { batch } from "r-state-tree";
import type {
  MergeCheckLogTarget,
  MergeCheckOutput,
} from "../../contracts/worktrees/merge-queue-history";
import type { MergeCheckLog } from "../models/MergeCheckLog";

const isOf = (log: MergeCheckLog, { checkId, step }: MergeCheckLogTarget) =>
  log.checkId === checkId && log.step === step;

export const clearMergeCheckLog = (log: MergeCheckLog) =>
  batch(() => {
    log.checkId = undefined;
    log.parts.splice(0);
    log.observationError = undefined;
  });

/** What does not follow the loaded output starts it again, for example after a reconnect. */
export const applyMergeCheckOutput = (
  log: MergeCheckLog,
  target: MergeCheckLogTarget,
  part: MergeCheckOutput,
) =>
  batch(() => {
    if (!isOf(log, target) || part.missing || log.parts.at(-1)?.to !== part.from)
      log.parts.splice(0);
    log.checkId = target.checkId;
    log.step = target.step;
    log.observationError = undefined;
    log.parts.push(part);
  });

export const applyEarlierMergeCheckOutput = (
  log: MergeCheckLog,
  target: MergeCheckLogTarget,
  part: MergeCheckOutput,
) => {
  if (isOf(log, target) && log.parts[0]?.from === part.to) log.parts.unshift(part);
};
