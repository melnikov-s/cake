import { cakeLinkForms } from "../../../contracts/conversations/cake-link";
import type { CakeOperationRegistry } from "./cake-operation-registry";
import { renderPromptTemplate } from "./prompt-template";
import voiceChatPromptTemplate from "./prompts/voice-chat.md?raw";

/** What a Project Chat's agent has to know about its project in voice mode. */
export interface VoiceChatProject {
  readonly name: string;
  readonly path: string;
  readonly address: string;
  /** How finished work is merged here. */
  readonly autoMerge: string;
  /** What the user wrote for this chat in the project's settings. */
  readonly instructions?: string;
}

/** The commands that a spoken request needs most, with their inputs. */
const voiceOperations = (operations: CakeOperationRegistry) =>
  [
    operations.operationReference("subagents.start", [
      "projectPath",
      "continuation",
      "messageRefs",
    ]),
    operations.operationReference("sessions.create", [
      "worktreeName",
      "resultDelivery",
      "todoId",
      "newTodo",
      "messageRefs",
    ]),
    operations.operationReference(
      "sessions.send",
      ["delivery", "resultDelivery", "messageRefs"],
      [],
      ["sessionId"],
    ),
    operations.operationReference("subagents.follow-up", ["messageRefs"]),
    operations.operationReference("subagents.abort"),
    operations.operationReference("sessions.abort", ["reason"]),
    operations.operationReference("todos.read", ["id", "ids"]),
    operations.operationReference("todos.create", ["description"]),
    operations.operationReference("todos.update", [
      "description",
      "remainingWork",
      "state",
      "needsAttention",
      "attentionReason",
      "attentionRequestId",
    ]),
    operations.operationReference("sessions.resolve", [], ["targets"]),
  ]
    .filter((line) => line !== undefined)
    .join("\n");

/** Everything but the user's own instructions and what the new session has to know. */
export const voiceChatSystemPrompt = (
  project: VoiceChatProject,
  cakeDocsDirectory: string,
  operations: CakeOperationRegistry,
) =>
  renderPromptTemplate(voiceChatPromptTemplate, {
    projectName: JSON.stringify(project.name),
    projectPath: JSON.stringify(project.path),
    address: project.address,
    autoMerge: project.autoMerge,
    cakeDocsDirectory,
    cakeLinkForms,
    operations: voiceOperations(operations),
  });
