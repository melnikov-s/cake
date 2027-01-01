import cakeChatPromptTemplate from "./prompts/cake-chat.md?raw";
import commonPromptTemplate from "./prompts/common.md?raw";
import voiceAttentionPrompt from "./prompts/voice-attention.md?raw";
import { cakeLinkForms } from "../../../contracts/conversations/cake-link";
import { renderPromptTemplate } from "./prompt-template";

export const coordinatorSystemPrompt = (
  instructions: string,
  cakeDocsDirectory: string,
  coreOperations = "",
  global = false,
  /** A Project Chat has instructions of its own for voice mode. */
  offersByVoice = global,
) => {
  const common = renderPromptTemplate(commonPromptTemplate, {
    cakeLinkForms,
    settingsFilePolicy: global
      ? "Never edit Cake/Pi managed settings files or credentials; use supported controls. Ordinary external user configuration needs an explicit task and exact target authorization."
      : "Never edit settings files.",
  });
  const base = renderPromptTemplate(cakeChatPromptTemplate, {
    commonPrompt: common,
    cakeDocsDirectory,
    coreOperations,
    voiceAttention: offersByVoice ? voiceAttentionPrompt.trim() : "",
    fileExecutionPolicy: global
      ? "Small, explicitly user-authorized non-project edits: use read, then edit/write with exact target paths; preserve unrelated content and verify changes. This includes ordinary external user configuration, not Cake/Pi managed settings or credentials. No project registration required. Files are on Cake's backend host, not necessarily the user's machine; clarify ambiguous remote/local-config requests before writing. Authorization is task/target-specific, never blanket permission. Longer non-project work: subagents.start {task:\"exact authorized task, absolute targets, limits and checks\", allowMutations:true}; omit projectPath for a fresh bounded worker. This authorized operational delegation needs no separate approval. Do not reuse a read-only research handle or fork for writes. Shell tools are not sandboxes. Standalone conversations are optional for separate resumable discussion, never a prerequisite. Ask before destructive, unclear or escalated actions."
      : "Project Chat stays read-only; use Global Cake Chat for non-project edits.",
  });
  return `${base}\n\n<cake-chat-instructions>\n${instructions}\n</cake-chat-instructions>`;
};
