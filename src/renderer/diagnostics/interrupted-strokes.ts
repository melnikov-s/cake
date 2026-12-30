import type { ClientReport } from "../../contracts/diagnostics/client-report";
import { problemReports } from "./problem-reports";

type Interruption = Required<
  Pick<ClientReport, "event" | "reason" | "idChanged" | "captureLost" | "buttons" | "durationMs">
>;

const MAX_REPORTED = 5;
let interruptions = 0;

/** The system ended a stroke in an unusual way. The stroke is kept; this tells which way it was. */
export function reportInterruptedStroke(interruption: Interruption) {
  if (++interruptions > MAX_REPORTED) return;
  console.warn("[cake] A Talk & Draw stroke was interrupted", interruption);
  problemReports.report({ name: "StrokeInterrupted" }, { kind: "stroke", ...interruption });
}
