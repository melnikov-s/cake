import type { ClientReport } from "../../contracts/diagnostics/client-report";
import { safeError } from "../../utils/safe-error";
import { causingAction, type UserAction } from "./user-actions";

const MAX_WAITING = 20;
const RETRY_MS = 5_000;
const SAME_PROBLEM_MS = 60_000;
const MAX_KNOWN = 100;

type Problem = Pick<
  ClientReport,
  "kind" | "request" | "failure" | "sessionId" | "partId" | "artifactId" | "phase"
>;
type Waiting = Omit<ClientReport, "agoMs"> & { readonly at: number };
/** False when there is no connection to send it over. */
type Send = (report: ClientReport) => Promise<boolean>;

/**
 * Sends a window's problems to Cake's log. Keeps a few while there is no connection, and counts
 * a problem that repeats instead of sending it again.
 */
export class ProblemReports {
  private readonly waiting: Waiting[] = [];
  private readonly known = new Map<string, { sentAt: number; repeats: number }>();
  private readonly seen = new WeakSet<object>();
  private send: Send | undefined;
  private sending = false;

  /** Reports from before the connection exists wait for it. */
  connect(send: Send) {
    this.send = send;
    void this.flush();
  }

  report(cause: unknown, problem: Problem, action: UserAction | undefined = causingAction()) {
    try {
      if (cause instanceof Object) {
        if (this.seen.has(cause)) return;
        this.seen.add(cause);
      }
      const error = safeError(cause);
      const at = Date.now();
      const key = JSON.stringify([problem, error.type, error.code, error.at?.[0]]);
      const known = this.known.get(key);
      if (known && at - known.sentAt < SAME_PROBLEM_MS) {
        known.repeats += 1;
        return;
      }
      if (this.known.size >= MAX_KNOWN) this.known.clear();
      this.known.set(key, { sentAt: at, repeats: 0 });
      this.waiting.push({
        ...problem,
        error,
        at,
        ...(action ? { trace: action.trace } : null),
        ...(action?.label ? { action: action.label } : null),
        ...(action?.started.length ? { started: [...action.started] } : null),
        ...(known?.repeats ? { repeats: known.repeats } : null),
      });
      if (this.waiting.length > MAX_WAITING) this.waiting.shift();
      void this.flush();
    } catch {
      // A report must never become the next problem.
    }
  }

  private async flush() {
    if (this.sending || !this.send) return;
    this.sending = true;
    try {
      while (this.waiting.length) {
        const { at, ...report } = this.waiting[0]!;
        const agoMs = Math.min(86_400_000, Math.max(0, Date.now() - at));
        if (!(await this.send({ ...report, agoMs }))) {
          setTimeout(() => void this.flush(), RETRY_MS);
          return;
        }
        this.waiting.shift();
      }
    } finally {
      this.sending = false;
    }
  }
}

/** One per window. */
export const problemReports = new ProblemReports();

/** Errors and rejections that no code in the window handled. */
export function observeWindowErrors(target: Window, reports: ProblemReports): () => void {
  const failed = (event: ErrorEvent) => {
    // Chromium announces a harmless layout loop this way, without an error.
    if (!event.error && event.message.startsWith("ResizeObserver loop")) return;
    reports.report(event.error, { kind: "error" });
  };
  const rejected = (event: PromiseRejectionEvent) =>
    reports.report(event.reason, { kind: "rejection" });
  target.addEventListener("error", failed);
  target.addEventListener("unhandledrejection", rejected);
  return () => {
    target.removeEventListener("error", failed);
    target.removeEventListener("unhandledrejection", rejected);
  };
}
