import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";

/** Landing targets can be shared or different from the session family's parent. */
export const childCheckoutsFirst = (
  directories: readonly string[],
  records: readonly WorktreeRecord[],
): string[] => {
  const targets = new Map(
    records.map((record) => [record.worktreePath, record.parentWorktreePath]),
  );
  const depth = (directory: string) => {
    const seen = new Set<string>();
    let current: string | undefined = directory;
    while (current && !seen.has(current)) {
      seen.add(current);
      current = targets.get(current);
    }
    return seen.size;
  };
  return [...new Set(directories)].sort((a, b) => depth(b) - depth(a));
};
