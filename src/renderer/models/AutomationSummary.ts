import { Model, id } from "r-state-tree";
import type {
  AutomationContext,
  AutomationId,
  AutomationState,
  AutomationActivity,
  AutomationSummary as SummaryData,
} from "../../contracts/automations/automation-data";

/** Passive management projection; saved definitions are not sessions. */
export class AutomationSummary extends Model {
  @id id: AutomationId | undefined;
  name = "";
  context: AutomationContext = { _tag: "Global" };
  state: AutomationState = { _tag: "paused" };
  activity: AutomationActivity = { runningSessions: 0, queuedOccurrences: 0 };
  /** How the newest finished run ended. */
  lastRun: SummaryData["lastRun"];
  nextScheduledAt: string | undefined;
  /** What an automation without a schedule waits for. */
  waitsFor: SummaryData["waitsFor"];
}
