import { useNow } from "../../lib/merge-queue-status";
import { formatElapsed } from "../ui/loading-state";

export function Elapsed({ start }: { start: number }) {
  const now = useNow(true);
  return <span className="tabular-nums">{formatElapsed(now - start)} elapsed</span>;
}
