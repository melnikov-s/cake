import type { ContributionStats } from "../../../contracts/worktrees/worktree-changes";
import { cn } from "@/lib/utils";
import { ChangeStats } from "./change-stats";

/** Lines changed by a session's commits, without uncommitted edits. Session rows distinguish zero from unknown. */
export function ContributionStatsText({
  stats,
  showZero = false,
  className,
}: {
  stats?: ContributionStats;
  showZero?: boolean;
  className?: string;
}) {
  if (!stats || (!showZero && stats.additions === 0 && stats.deletions === 0)) return null;
  return (
    <span
      data-slot="contribution-stats"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-normal tabular-nums",
        className,
      )}
      role="img"
      aria-label={`Contribution: +${stats.additions} −${stats.deletions}`}
      title="Lines changed by this worktree's commits, without uncommitted edits or binary files"
    >
      <ChangeStats
        additions={stats.additions}
        deletions={stats.deletions}
        className="gap-1 font-sans"
      />
    </span>
  );
}
