import type { DiskWriteFile, DiskWritePeriod } from "../../src/contracts/application/disk-writes";

export interface DiskWriteBudget {
  /** All counted files together. */
  readonly bytes: number;
  /** One file. Catches a small file that is rewritten in a loop. */
  readonly writesPerFile: number;
}

/**
 * TEMPORARY: these two files are still rewritten in full, and another change is fixing that.
 * Remove each entry when its fix lands; the budgets below already describe the fixed behavior.
 */
const temporaryExceptions = ["window-state.json", "session-families.json"];

const isException = ({ file }: DiskWriteFile, exceptions: readonly string[]) =>
  exceptions.some((name) => file.endsWith(`/${name}`));

/** What was written between two readings of the same counter, largest first. */
export function writesBetween(before: DiskWritePeriod, after: DiskWritePeriod): DiskWriteFile[] {
  const earlier = new Map(before.files.map((entry) => [entry.file, entry]));
  return after.files
    .map(({ file, bytes, writes }) => ({
      file,
      bytes: bytes - (earlier.get(file)?.bytes ?? 0),
      writes: writes - (earlier.get(file)?.writes ?? 0),
    }))
    .filter(({ writes }) => writes > 0)
    .sort((a, b) => b.bytes - a.bytes);
}

/** One line per broken rule, so that a failing check names the file to look at. */
export function overBudget(
  written: readonly DiskWriteFile[],
  budget: DiskWriteBudget,
  exceptions: readonly string[] = temporaryExceptions,
): string[] {
  const counted = written.filter((entry) => !isException(entry, exceptions));
  const bytes = counted.reduce((sum, entry) => sum + entry.bytes, 0);
  return [
    ...(bytes > budget.bytes
      ? [`${bytes} bytes written, budget ${budget.bytes}, most by ${counted[0]!.file}`]
      : []),
    ...counted
      .filter(({ writes }) => writes > budget.writesPerFile)
      .map(({ file, writes }) => `${file} written ${writes} times, budget ${budget.writesPerFile}`),
  ];
}
