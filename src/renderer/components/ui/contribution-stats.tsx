import type {
  ContributionStats,
  WorktreeStats,
} from "../../../contracts/worktrees/worktree-changes";
import { cn } from "@/lib/utils";
import { ChangeStats } from "./change-stats";
import { StatusDot } from "./status-dot";

const lines = ({ additions, deletions }: ContributionStats) => `+${additions} −${deletions}`;

/** Lines a session's worktree changes, with a dot while some are uncommitted. Session rows distinguish zero from unknown. */
export function ContributionStatsText({
  stats,
  showZero = false,
  className,
}: {
  stats?: WorktreeStats;
  showZero?: boolean;
  className?: string;
}) {
  if (!stats || (!showZero && !stats.split && stats.additions === 0 && stats.deletions === 0))
    return null;
  const split =
    stats.split &&
    `${lines(stats.split.committed)} committed, ${lines(stats.split.uncommitted)} uncommitted`;
  return (
    <span
      data-slot="contribution-stats"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-normal tabular-nums",
        className,
      )}
      role="img"
      aria-label={`Contribution: ${lines(stats)}${split ? ` (${split})` : ""}`}
      aria-description="Lines this worktree changes, without binary files"
      data-tooltip={`Lines this worktree changes, without binary files${split ? `: ${split}` : ""}`}
    >
      <ChangeStats
        additions={stats.additions}
        deletions={stats.deletions}
        className="gap-1 font-sans"
      />
      {split && <StatusDot data-slot="uncommitted-marker" size="sm" />}
    </span>
  );
}
