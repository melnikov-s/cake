import researchPromptTemplate from "./runtime/prompts/general-research.md?raw";
import projectInvestigationPromptTemplate from "./runtime/prompts/project-investigation.md?raw";
import subagentPromptTemplate from "./runtime/prompts/subagent.md?raw";
import investigationOnlyPolicy from "./runtime/prompts/worker-investigation-only.md?raw";
import mutationPolicy from "./runtime/prompts/worker-mutations.md?raw";
import { renderPromptTemplate } from "./runtime/prompt-template";

/**
 * Whether the worker's integration receives Cake-hosted tools (`message_parent`, `cake`).
 * A custom integration without `capabilities.tools` cannot call them, so its prompts
 * route blockers and missing inputs to the final report instead.
 */
export interface WorkerToolOptions {
  readonly cakeTools?: boolean;
}

/** Options shared by Cake Chat workers; mutations are opt-in per worker. */
export interface CakeChatWorkerPromptOptions extends WorkerToolOptions {
  readonly allowMutations: boolean;
}

const workerMutationPolicy = ({ allowMutations }: CakeChatWorkerPromptOptions) =>
  (allowMutations ? mutationPolicy : investigationOnlyPolicy).trim();

/** Isolated system prompt for a project-free Cake Chat general researcher. */
export function researchSystemPrompt(options: CakeChatWorkerPromptOptions): string {
  const cakeTools = options.cakeTools ?? true;
  return renderPromptTemplate(researchPromptTemplate, {
    toolAccess: cakeTools
      ? "Use read/bash/message_parent; cake reads only explicitly shared attachments/message refs."
      : "Use only your own tools.",
    mutationPolicy: workerMutationPolicy(options),
    blockerPolicy: cakeTools
      ? "message_parent: blockers/questions only."
      : "State blockers/questions in the report.",
  });
}

/** Appended policy for a Cake Chat project investigator bound to a registered root. */
export function projectInvestigationSystemPrompt(options: CakeChatWorkerPromptOptions): string {
  const cakeTools = options.cakeTools ?? true;
  return renderPromptTemplate(projectInvestigationPromptTemplate, {
    mutationPolicy: workerMutationPolicy(options),
    inputPolicy: cakeTools
      ? "Read only explicitly shared attachments and exact message refs through cake."
      : "Shared attachments and message refs are unavailable.",
    missingInputs: cakeTools ? "ask the parent" : "say so in the final report",
    blockerPolicy: cakeTools
      ? "Use message_parent only for blockers/questions."
      : "State blockers/questions in the final report.",
  });
}

export function subagentSystemPrompt(
  additionalInstructions?: string,
  { cakeTools = true }: WorkerToolOptions = {},
): string {
  return renderPromptTemplate(subagentPromptTemplate, {
    toolPolicy: cakeTools
      ? "Use available tools. message_parent is for substantive blockers/questions, not acknowledgments."
      : "State blockers/questions in your final report.",
    additionalInstructionsSection: additionalInstructions
      ? `Additional instructions:\n\n${additionalInstructions}`
      : "",
  });
}
