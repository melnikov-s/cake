import { integrationModelGuidance } from "../../../contracts/model-presets/cake-model-selection";
import type { CakeOperationRegistry } from "./cake-operation-registry";
import browserPrompt from "./prompts/browser.md?raw";

/** Curate common options, never copy their schemas or advertise unregistered controls. */
export function coreChatOperations(operations: CakeOperationRegistry): string {
  const lines: string[] = [];
  const add = (
    command: string,
    common: readonly string[] = [],
    expand: readonly string[] = [],
    callerRequired: readonly string[] = [],
  ) => {
    const reference = operations.operationReference(command, common, expand, callerRequired);
    if (reference) lines.push(reference);
    return Boolean(reference);
  };
  if (add("sessions.create", ["worktreeName", "model", "resultDelivery", "todoId", "newTodo"]))
    lines.push(`model: ${integrationModelGuidance}`);
  add("subagents.start", ["projectPath", "continuation", "todoId"]);
  add("subagents.follow-up");
  if (add("sessions.fork", ["resultDelivery", "todoId"]))
    lines.push("Fork: include unfinished-exchange specifics in initialPrompt.");
  add("todos.list", ["state", "query", "limit", "offset"]);
  if (add("todos.read", ["id", "ids"]))
    lines.push("Read several to-dos with one call: ids takes up to 50.");
  add("todos.create", ["associations"], ["associations"]);
  if (
    add("todos.update", [
      "title",
      "description",
      "status",
      "remainingWork",
      "state",
      "associations",
      "needsAttention",
      "attentionReason",
      "attentionRequestId",
    ])
  )
    lines.push(
      "Standalone completion/reopening: state done/open. Clear remainingWork with null before agent completion; while set, or after an explicit open, resolved session-linked work stays open. Revision conflict: reread before retrying.",
    );
  // Omission targets the sender's recorded parent; permanent chats have none, so always address.
  if (add("sessions.send", ["delivery", "resultDelivery"], [], ["sessionId"]))
    lines.push(
      "delivery: steer corrects active work; prompt asks or assigns now; queue orders future work. fyi is context only: no wake, read only with the next human message, never request action or a response. Omission steers active/starts idle. Use resultDelivery: reply for an owed response, not with fyi. FYI cannot forward attachments. Receipt is intake, not execution.",
    );
  add("sessions.abort", ["reason"]);
  if (add("sessions.set-model"))
    lines.push(
      "Idle: set only. Active: stop, join cleanup, set, Continue once. Self: accepted is not success; verify sessions.model-switch-status. Never send a second Continue.",
    );
  if (add("sessions.tool-prune"))
    lines.push(
      "Only when asked, or as the agent of a merge batch for that batch's sessions: tool prune deterministically strips tool calls/results, preserves dialogue, and makes no model call. sessions.compact/compact-batch generate model summaries; never substitute them for tool prune.",
    );
  add("worktrees.merge-and-resolve");
  if (add("worktrees.merge"))
    lines.push(
      "Owner sessionId; never manual Git landing. Inspect outcome/nextStep; merge-only: merging never resolves.",
    );
  if (add("sessions.resolve", [], ["targets"]))
    lines.push(
      "resolved:true closes, resolved:false restores. Delegated Sessions need no approval; User Sessions do.",
    );
  if (add("messages.read", ["offset", "maxChars"]))
    lines.push(
      'Known report ref: read directly; page with nextOffset as offset. Link the exact original as "Full agent response", not reminders/private Pi IDs.',
    );
  if (add("widgets.attach", [], ["target"]))
    lines.push(
      "Targets are categories across Cake. tab: full Workspace pane beside To-dos/Sessions. Keep the target unchanged when moving; tabs follow conversation applicability and stay active when unselected. Moving keeps identity/state; duplication uses widgets.instantiate.",
    );
  add("widgets.detach");
  add("widgets.attachments");
  return [
    ...(lines.length
      ? [
          [
            "## Core chat operations",
            "Use directly: cake({command,input}). Calling sketches: ? = optional; other keys required. Exact returned IDs/revisions only. Advanced options/specialists stay behind help.",
            ...lines,
          ].join("\n"),
        ]
      : []),
    ...(operations.operationReference("browser.cdp") ? [browserPrompt.trim()] : []),
  ].join("\n\n");
}
