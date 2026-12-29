import researchPromptTemplate from "./runtime/prompts/general-research.md?raw";
import readOnlyPromptTemplate from "./runtime/prompts/read-only-subagent.md?raw";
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

/**
 * All that Cake tells a fresh read-only worker of a permanent chat, with or without a project. Every
 * lookup pays for it, so add a rule only if you can name the task that goes wrong without it.
 */
export function readOnlySubagentSystemPrompt({
  cakeTools = true,
  projectReads = false,
}: WorkerToolOptions & {
  /** It can look up the to-dos and saved dialogue of its project. */
  readonly projectReads?: boolean;
} = {}): string {
  return renderPromptTemplate(readOnlyPromptTemplate, {
    projectReads: projectReads
      ? " For this project's to-dos and saved conversations, call cake {command}: todos and memory list the read commands, <command>.help has the input. It reads no other project and no side chats."
      : "",
    questionPolicy: cakeTools
      ? "Ask with message_parent only if you cannot finish without an answer."
      : "Put questions in your final answer. Nobody can reply before it.",
  });
}

/** Isolated system prompt for a project-free Cake Chat worker that may make changes. */
export function operationsSystemPrompt({ cakeTools = true }: WorkerToolOptions = {}): string {
  return renderPromptTemplate(researchPromptTemplate, {
    toolAccess: cakeTools
      ? "cake reads only explicitly shared attachments/message refs."
      : "Cake tools are unavailable.",
    mutationPolicy: mutationPolicy.trim(),
    blockerPolicy: cakeTools
      ? "message_parent: blockers/questions only."
      : "State blockers/questions in the report.",
  });
}

/** Appended policy for a project worker that loads the project's own instructions. */
export function projectInvestigationSystemPrompt(options: CakeChatWorkerPromptOptions): string {
  const cakeTools = options.cakeTools ?? true;
  return renderPromptTemplate(projectInvestigationPromptTemplate, {
    mutationPolicy: workerMutationPolicy(options),
    inputPolicy: cakeTools
      ? options.allowMutations
        ? "Read only explicitly shared attachments and exact message refs through cake."
        : "Through cake, read only explicitly shared attachments and exact message refs and, if it lists the topics todos and memory, this project's to-dos and saved conversations."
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
