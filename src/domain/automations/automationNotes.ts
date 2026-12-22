import { Effect } from "effect";
import type { Automation } from "../../contracts/automations/automation-data";
import type {
  AutomationNoteReadInput,
  AutomationNotesPageInput,
} from "../../contracts/automations/automation-notes";
import { AutomationNotes } from "../../services/storage/AutomationNotes";

// Old notes used a separate owner key; new automations use their existing stable ID.
const owner = (automation: Automation) => automation.memoryId ?? automation.id;
export const list = Effect.fn("Automations.notes.list")(function* (
  automation: Automation,
  page: AutomationNotesPageInput,
) {
  return yield* (yield* AutomationNotes).list(owner(automation), page);
});
export const read = Effect.fn("Automations.notes.read")(function* (
  automation: Automation,
  page: AutomationNoteReadInput,
) {
  return yield* (yield* AutomationNotes).read(owner(automation), page);
});
export const write = Effect.fn("Automations.notes.write")(function* (
  automation: Automation,
  text: string,
  sourceSessionId: string,
) {
  return yield* (yield* AutomationNotes).write(owner(automation), text, sourceSessionId);
});
