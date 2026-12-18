import operatingBasics from "../../../docs/agent/family-startup.md?raw";
import template from "./prompts/child-startup.md?raw";
import {
  resultDeliveryBehavior,
  type ResultDelivery,
} from "../../contracts/conversations/result-delivery";
import type { ChildSessionAssignment } from "../../contracts/project-sessions/child-session-assignment";
import { renderProjectSessionPrompt } from "../project-sessions/projectSessionPromptTemplate";

/** Routing comes from the persisted family binding, not prompt text. */
export function childSessionStartup(input: {
  readonly resultDelivery: ResultDelivery;
  readonly assignmentReceipt: { readonly boardId: string; readonly sequence: number };
  readonly assignment: ChildSessionAssignment;
}): string {
  const instructions = renderProjectSessionPrompt(template, {
    operatingBasics: operatingBasics.trim(),
    resultDelivery: input.resultDelivery,
    resultBehavior: resultDeliveryBehavior[input.resultDelivery],
    assignmentSequence: String(input.assignmentReceipt.sequence),
  });
  return [instructions, `Description: ${input.assignment.description}`, input.assignment.body].join(
    "\n\n",
  );
}
