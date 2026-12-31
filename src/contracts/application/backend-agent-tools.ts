import { toDraft07JsonSchema } from "../serialization/json-contract";
import { sessionParentGuidance } from "../project-sessions/session-reference";
import { sessionMessageDeliveryGuidance } from "../conversations/session-message-delivery";
import { pendingReportAcknowledgeGuidance } from "../conversations/pending-report";
import { promptFilesGuidance } from "../conversations/prompt-files";
import { sessionModelSwitchDefinitions } from "../conversations/session-model-switch";
import { sessionCompactionDefinitions } from "../project-sessions/session-compaction";
import { sessionResolveDefinition } from "../project-sessions/session-resolve-control";
import { diagnosticsSearchDefinition } from "../diagnostics/diagnostics-search";
import { sessionPurposeSetDefinition } from "../project-sessions/session-purpose-control";
import { resultDeliveryGuidance } from "../conversations/result-delivery";
import { compactDiscoveryGuidance } from "../agent/discovery-result-text";
import { sessionInfoGuidance, sessionInfoResult } from "../project-sessions/session-info";
import { sessionListGuidance, sessionListResult } from "../project-sessions/agent-session-list";
import { Schema } from "effect";
import { CakeControlTool } from "../cake-chats/cake-chat-data";
import { BackendAgentInvocation } from "./backend-agent-control";
import { automationToolDescriptions } from "../automations/agent-automations";
import {
  agentTriggerExamples,
  agentScheduleGuidance,
  agentScheduleSummary,
} from "../scheduled-messages/agent-scheduled-messages";

/** Data-only discovery. These operations execute in the backend, never in the window gateway. */
const definitions = [
  ...automationToolDescriptions.map(({ command, summary, result }) => ({
    command,
    scope: "global",
    discovery: {
      topic: "automations",
      summary,
      result,
      guidance: ["automations.list", "automations.history"].includes(command)
        ? [compactDiscoveryGuidance]
        : [],
    },
  })),
  ...sessionModelSwitchDefinitions.map(
    ({ command, topic, summary, guidance, examples, result }) => ({
      command,
      scope: "global",
      discovery: { topic, summary, guidance, examples, result },
    }),
  ),
  ...sessionCompactionDefinitions.map(
    ({ command, topic, summary, guidance, examples, result }) => ({
      command,
      scope: "global",
      discovery: { topic, summary, guidance, examples, result },
    }),
  ),
  {
    command: diagnosticsSearchDefinition.command,
    scope: "global",
    discovery: {
      topic: diagnosticsSearchDefinition.topic,
      summary: diagnosticsSearchDefinition.summary,
      guidance: diagnosticsSearchDefinition.guidance,
      examples: diagnosticsSearchDefinition.examples,
      result: diagnosticsSearchDefinition.result,
    },
  },
  { command: "projects.list", scope: "internal" },
  { command: "projects.info", scope: "internal" },
  {
    command: "project.settings.get",
    scope: "internal",
  },
  {
    command: "project.settings.update",
    scope: "internal",
  },
  // Cake Chat owns the strictly typed operations (cake-chat-project-operations.ts).
  { command: "projects.settings.get", scope: "internal" },
  { command: "projects.settings.update", scope: "internal" },
  {
    command: "session-labels.list",
    scope: "global",
    discovery: {
      topic: "session-labels",
      summary: "List session labels",
    },
  },
  {
    command: "sessions.list",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "List non-resolved sessions and project identity",
      guidance: sessionListGuidance,
      result: sessionListResult,
      examples: [
        {
          input: {},
        },
        {
          input: {
            projection: "workflow",
          },
        },
      ],
    },
  },
  {
    command: "sessions.info",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Inspect target metadata",
      guidance: [...sessionInfoGuidance],
      result: sessionInfoResult,
    },
  },
  {
    command: "sessions.cake",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Call target's scoped Cake capability",
      guidance: [
        "This exposes the parent's full live Cake catalog, including artifacts, browser, models, plugins, worktrees, session configuration, forks and family operations when available.",
        "Use command: help for topics, a topic for operation summaries, or <operation>.help directly for an exact input contract. Invoke with operation arguments in input; <operation>.output-schema opts into the full result schema.",
        "Singular session.*, context.* and other session-scoped operations apply to the targeted parent, never to the assistant's side chat. Do not claim success without checking the operation result.",
      ],
      examples: [
        {
          input: {
            sessionId: "parent-session-id",
            command: "help",
          },
        },
      ],
    },
  },
  {
    command: "sessions.context",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Inspect target context usage",
    },
  },
  {
    command: "sessions.usage",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Read target usage/cost",
    },
  },
  {
    command: "sessions.commands",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "List queueable commands",
    },
  },
  {
    command: "sessions.reports",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "List pending report obligations",
      guidance: [compactDiscoveryGuidance],
      result:
        "Compact pending report ID/admissions/session/handle/status/task rows; report bodies require sessions.reports.read.",
    },
  },
  {
    command: "sessions.reports.read",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Read pending report slice",
    },
  },
  {
    command: "sessions.reports.acknowledge",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Attest visible report handling",
      guidance: [pendingReportAcknowledgeGuidance],
    },
  },
  {
    command: "sessions.deliveries",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "List failed result deliveries",
      result:
        "Own failed handoffs with IDs, error, attempt count and retrying/paused status; no result bodies.",
    },
  },
  {
    command: "sessions.deliveries.retry",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Retry a failed result delivery",
      guidance: [
        "After fixing the reported cause, re-arm one own failed handoff. This retries delivery, never the original task; admission receipts still prevent duplicates.",
      ],
      examples: [{ input: { id: "delivery-id" } }],
    },
  },
  {
    command: "sessions.set-landing-hold",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Hold or release the landing of a session your Project Chat delegated",
      guidance: [
        "reason holds finished work for something other than the work itself, such as “Waiting for the full check of main”. Before or after the session finishes; again to change the reason. At launch, pass sessions.create landingHold: {reason} instead. Users see the reason on the session and its to-do, which stays out of Needs attention. Never for something the user must decide.",
        "The worker still declares readiness as usual. reason: null releases: Cake then lands the declared commit if it is unchanged and the usual landing checks allow it. A hold or its release never grants merge permission, merges, resolves or wakes the worker.",
        "Release it yourself as soon as the reason is over. While you have nothing running, owed or scheduled that brings you back, Cake reminds you once and then asks the user.",
        "reason: null also ends an agent review hold, only after completing the review. That one always needs fresh readiness.",
        "freshReadinessRequired: true in the result means nothing lands by itself: ask the session for it with sessions.send. Unchanged, already validated work needs no repeated checks.",
        "Refused while Cake is landing the work. The user can release a hold in the merge queue; a passive notice then tells you. Do not set it again unless the user asks.",
      ],
      examples: [
        { input: { sessionId: "session-id", reason: "Waiting for the full check of main" } },
        { input: { sessionId: "session-id", reason: null } },
      ],
    },
  },
  {
    command: "sessions.set-fast-track",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Put a session your Project Chat delegated on the fast track, or take it off",
      guidance: [
        "Fast track: the work skips the merge queue and its full check, so nothing tests it together with other work first. Only when the user asks for it, when the user has a standing rule for that kind of work, or for the fix that a paused batch waits for. At launch, pass sessions.create fastTrack: true instead. The user can also change it in the session's menu.",
        "The worker declares readiness as usual. Cake then merges and resolves at once, with the usual Git checks and conflict handling, also while the queue is stopped. Work that already waits in the queue leaves it, also out of a running batch, which goes on without it. enabled: false puts work that has not started to merge back under the queue.",
        "It gives no other permission: a landing hold or a hold in the queue still keeps the work until it is released. Refused in a project with a merge manager, with Auto-merge off or that merges outside Cake. With mergeBatchStart manual it is refused too, because nothing merges by itself then: when the user asks for such work, start it with worktrees.startMergeBatch, or merge it without the full check with worktrees.mergeNow. If one of these changes later, the work goes through the queue again or waits there until somebody starts it.",
        "Refused while Cake is landing the work. sessions.list projection:workflow and worktrees.mergeQueue show what is set. After a repair merged, a stopped queue still needs worktrees.restartMergeQueue; a paused batch goes on by itself.",
      ],
      examples: [
        { input: { sessionId: "session-id", enabled: true } },
        { input: { sessionId: "session-id", enabled: false } },
      ],
    },
  },
  {
    command: "sessions.send",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Message target; omission reaches recorded parent",
      guidance: [
        "projects.list returns projectChatId; send directly. No checkout/hash/history lookup. Receipt proves admission/retention, not execution.",
        "Omit sessionId to message the sender's recorded parent. No parent, resolved or unavailable parent: fail without forwarding or restoring. Explicit cake-chat addresses Global Cake Chat.",
        sessionParentGuidance,
        "Self-targets cannot create a messaging thread; they do not auto-forward.",
        promptFilesGuidance,
        resultDeliveryGuidance,
        sessionMessageDeliveryGuidance,
      ],
    },
  },
  {
    command: "sessions.reply",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Reply in current exchange",
      guidance: [
        promptFilesGuidance,
        "Do not use delivery: fyi for an owed reply. An FYI is context only, never wakes the recipient, and waits for their next human message.",
      ],
    },
  },
  {
    command: "sessions.thread",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Inspect current exchange",
    },
  },
  {
    command: "sessions.close-thread",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Close current exchange",
    },
  },
  {
    command: "sessions.schedule",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: agentScheduleSummary,
      guidance: agentScheduleGuidance,
      examples: [
        { input: { text: "Check the PR status.", repeatEverySeconds: 180 } },
        { input: { text: "Remind me to review the build.", delaySeconds: 15 } },
        ...agentTriggerExamples,
      ],
    },
  },
  {
    command: "sessions.scheduled",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "List scheduled messages",
    },
  },
  {
    command: "sessions.scheduled-info",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Read scheduled message",
    },
  },
  {
    command: "sessions.cancel-scheduled",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Cancel scheduled message",
    },
  },
  {
    command: "sessions.set-labels",
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Replace labels; first is primary",
      guidance: [
        "Call session-labels.list to discover label IDs available to the target session.",
        "Pass an empty labelIds array to clear all labels.",
      ],
      examples: [
        {
          input: {
            sessionId: "target-session-id",
            labelIds: ["00000000-0000-4000-8000-000000000001"],
          },
        },
        {
          input: {
            sessionId: "target-session-id",
            labelIds: [],
          },
          description: "Clear all labels.",
        },
      ],
    },
  },
  {
    command: sessionPurposeSetDefinition.command,
    scope: "global",
    discovery: {
      topic: sessionPurposeSetDefinition.topic,
      summary: sessionPurposeSetDefinition.summary,
      guidance: sessionPurposeSetDefinition.guidance,
      examples: sessionPurposeSetDefinition.examples,
      result: sessionPurposeSetDefinition.result,
    },
  },
  {
    command: sessionResolveDefinition.command,
    scope: "global",
    discovery: {
      topic: sessionResolveDefinition.topic,
      summary: sessionResolveDefinition.summary,
      guidance: sessionResolveDefinition.guidance,
    },
  },
  {
    command: "sessions.list-family",
    scope: "internal",
  },
] as const;

export function backendAgentTools() {
  return definitions.flatMap((definition) => {
    if (!("discovery" in definition)) return [];
    const schema = BackendAgentInvocation.members.find((member) =>
      Schema.is(member.fields.name)(definition.command),
    );
    if (!schema) throw new Error(`Missing backend control schema: ${definition.command}`);
    return [
      Schema.decodeUnknownSync(CakeControlTool)({
        examples: [],
        result: "A bounded authoritative Cake application result.",
        ...definition.discovery,
        command: definition.command,
        parameters: toDraft07JsonSchema(schema.fields.arguments),
      }),
    ];
  });
}
