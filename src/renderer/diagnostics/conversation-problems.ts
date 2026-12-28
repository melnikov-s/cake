import { isReportableId } from "../../contracts/diagnostics/client-report";
import { problemReports } from "./problem-reports";

const MAX_REPORTED = 500;
const reported = new Set<string>();

interface Problem {
  readonly sessionId: string;
  /** The item of the conversation that failed. Without it, a whole update or the view did. */
  readonly partId?: string;
  readonly componentStack?: string;
}

/** Records a failure that Cake contained in one conversation. */
export function reportConversationProblem(
  error: Error,
  { sessionId, partId, componentStack }: Problem,
) {
  if (partId !== undefined) {
    // Every snapshot repeats a bad item of the saved history, and scrolling mounts its row again.
    const key = JSON.stringify([sessionId, partId, error.message]);
    if (reported.has(key)) return;
    if (reported.size >= MAX_REPORTED) reported.clear();
    reported.add(key);
  }
  const place = partId === undefined ? sessionId : `${sessionId}, item ${partId}`;
  console.error(
    `[cake] Conversation problem in ${place}\n${error.stack ?? error.message}${componentStack ?? ""}`,
  );
  // The log takes only IDs. The console has any other form of them.
  problemReports.report(error, {
    kind: "conversation",
    ...(isReportableId(sessionId) ? { sessionId } : null),
    ...(partId !== undefined && isReportableId(partId) ? { partId } : null),
  });
}
