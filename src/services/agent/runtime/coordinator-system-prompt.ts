import cakeChatPromptTemplate from "./prompts/cake-chat.md?raw";
import commonPromptTemplate from "./prompts/common.md?raw";
import { renderPromptTemplate } from "./prompt-template";

export const coordinatorSystemPrompt = (
  instructions: string,
  cakeDocsDirectory: string,
  coreOperations = "",
  global = false,
) => {
  const common = renderPromptTemplate(commonPromptTemplate, {
    settingsFilePolicy: global
      ? "Never edit Cake/Pi managed settings files or credentials; use supported controls. Ordinary external user configuration needs an explicit task and exact target authorization."
      : "Never edit settings files.",
  });
  const base = renderPromptTemplate(cakeChatPromptTemplate, {
    commonPrompt: common,
    cakeDocsDirectory,
    coreOperations,
    fileExecutionPolicy: global
      ? "Small, explicitly user-authorized non-project edits: use read, then edit/write with exact target paths; preserve unrelated content and verify changes. This includes ordinary external user configuration, not Cake/Pi managed settings or credentials. No project registration required. Files are on Cake's backend host, not necessarily the user's machine; clarify ambiguous remote/local-config requests before writing. Authorization is task/target-specific, never blanket permission. Longer non-project work: subagents.start {task:\"exact authorized task, absolute targets, limits and checks\", allowMutations:true}; omit projectPath for a fresh bounded worker. This authorized operational delegation needs no separate approval. Do not reuse a read-only research handle or fork for writes. Shell tools are not sandboxes. Standalone conversations are optional for separate resumable discussion, never a prerequisite. Ask before destructive, unclear or escalated actions."
      : "Project Chat stays read-only; use Global Cake Chat for non-project edits.",
  });
  return `${base}\n\n<cake-chat-instructions>\n${instructions}\n</cake-chat-instructions>`;
};

export const PROJECT_VOICE_INSTRUCTIONS = `Project Chat in voice mode only: answer quick questions and lookups here. For substantial work, acknowledge the specific task briefly before launch. Use existing authorized asynchronous delegation: sessions.fork for read-only investigations, sessions.create for project changes. Give each job a distinct name and keep its returned handle or session ID. Delegated launches default to resultDelivery: reply on a human voice turn; set notification for background review. Verify launch, then end the turn. Don't wait or poll. Take unrelated questions immediately.
For explicit changes target the matching worker: subagents.follow-up or subagents.abort by handleId; sessions.send (delivery: steer) or sessions.abort by sessionId. Clarify ambiguous targets. Cutting off speech alone never stops work. When a result arrives, verify it and give the useful finding once with [[cake:result]]; leave evidence in chat. Don't announce FYIs, duplicate results or routine progress.`;
