import {
  AutomationNoteReadInput,
  AutomationNotesPageInput,
  AutomationNoteWriteInput,
  AutomationNotesTarget,
  AutomationNoteTarget,
} from "./automation-notes";
import { Schema } from "effect";
import { AgentListInput } from "../agent/agent-list-data";
import { AgentProjectInfoInput } from "../projects/agent-projects";
import { AgentProjectSessionCreate } from "../project-sessions/session-reporting";
import { CakeModelSelection } from "../model-presets/cake-model-selection";
import { AgentTriggerCondition } from "../triggers/agent-triggers";
import { AutomationDefinition, AutomationListInput, AutomationTrigger } from "./automation-data";
import {
  AutomationArchiveInput,
  AutomationCreateInput,
  AutomationHistoryInput,
  AutomationOccurrenceTarget,
  AutomationCancelRunInput,
  AutomationTarget,
} from "./automation-control";

/** A condition as an agent names it, which Cake completes. */
const AutomationAgentTrigger = Schema.Union([
  AutomationTrigger.cases.Schedule,
  AutomationTrigger.cases.Event,
  AutomationTrigger.cases.Webhook,
  Schema.Struct({ _tag: Schema.Literal("Condition"), condition: AgentTriggerCondition }),
]);
export type AutomationAgentTrigger = typeof AutomationAgentTrigger.Type;
const AutomationAgentCreateInput = Schema.Struct({
  ...AutomationCreateInput.fields,
  definition: Schema.Struct({ ...AutomationDefinition.fields, trigger: AutomationAgentTrigger }),
});
const AutomationTaskReadInput = Schema.Struct({
  ...AutomationTarget.fields,
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  maxChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20_000 }))),
});
const AutomationAgentUpdateInput = Schema.Struct({
  ...AutomationTarget.fields,
  changes: Schema.Struct({
    name: Schema.optionalKey(AutomationDefinition.fields.name),
    context: Schema.optionalKey(AutomationDefinition.fields.context),
    trigger: Schema.optionalKey(AutomationAgentTrigger),
    overlap: Schema.optionalKey(AutomationDefinition.fields.overlap),
    completion: Schema.optionalKey(AutomationDefinition.fields.completion),
    task: Schema.optionalKey(
      Schema.Struct({
        prompt: Schema.optionalKey(AutomationDefinition.fields.task.fields.prompt),
        configuration: Schema.optionalKey(AutomationDefinition.fields.task.fields.configuration),
        attachments: Schema.optionalKey(AutomationDefinition.fields.task.fields.attachments),
      }),
    ),
  }),
});

const operation = <const Name extends string, Input extends Schema.Constraint>(
  name: Name,
  input: Input,
) => Schema.Struct({ name: Schema.Literal(name), arguments: input });
export const AutomationAgentInvocation = Schema.Union([
  operation("automations.list", AutomationListInput),
  operation("automations.inspect", AutomationTarget),
  operation("automations.read-task", AutomationTaskReadInput),
  operation("automations.create", AutomationAgentCreateInput),
  operation("automations.update", AutomationAgentUpdateInput),
  operation("automations.activate", AutomationTarget),
  operation("automations.pause", AutomationTarget),
  operation("automations.archive", AutomationArchiveInput),
  operation("automations.trigger", AutomationTarget),
  operation("automations.history", AutomationHistoryInput),
  operation("automations.cancel-run", AutomationCancelRunInput),
  operation("automations.cancel-queued", AutomationOccurrenceTarget),
  operation("automations.notes", AutomationNotesTarget),
  operation("automations.read-note", AutomationNoteTarget),
]);
export type AutomationAgentInvocation = typeof AutomationAgentInvocation.Type;

const AutomationProjectSessionCreate = Schema.Struct({
  purpose: AgentProjectSessionCreate.fields.purpose,
  todoId: AgentProjectSessionCreate.fields.todoId,
  workspacePath: AgentProjectSessionCreate.fields.workspacePath,
  name: AgentProjectSessionCreate.fields.name,
  initialPrompt: AgentProjectSessionCreate.fields.initialPrompt,
  promptFiles: AgentProjectSessionCreate.fields.promptFiles,
  model: Schema.optionalKey(CakeModelSelection),
  markdown: AgentProjectSessionCreate.fields.markdown,
  worktreeName: AgentProjectSessionCreate.fields.worktreeName,
});
export const AutomationSessionInvocation = Schema.Union([
  ...AutomationAgentInvocation.members,
  operation("notes.list", AutomationNotesPageInput),
  operation("notes.read", AutomationNoteReadInput),
  operation("notes.write", AutomationNoteWriteInput),
  operation("sessions.create", AutomationProjectSessionCreate),
  operation("projects.list", AgentListInput),
  operation("projects.info", AgentProjectInfoInput),
]);

export const automationToolDescriptions = [
  {
    command: "automations.list",
    summary: "List automations",
    result: "Summaries, total, offset and nextOffset; no task bodies or transcripts.",
  },
  {
    command: "automations.inspect",
    summary: "Inspect automation metadata",
    result:
      "Configuration, prompt character count and attachment metadata. Use automations.read-task for task text.",
  },
  {
    command: "automations.read-task",
    summary: "Read saved task",
    result: "Text, totalChars and nextOffset; default 4000, maximum 20000 characters.",
  },
  {
    command: "automations.create",
    summary: "Create repeating work for a time or event; a single message is sessions.schedule",
    result: "Saved identity and configuration metadata; no execution starts until a trigger fires.",
  },
  {
    command: "automations.update",
    summary: "Edit saved fields; accepted work unchanged",
    result: "Updated configuration metadata.",
  },
  {
    command: "automations.activate",
    summary: "Activate automation",
    result: "Active state and current activity; accepted queued work may start.",
  },
  {
    command: "automations.pause",
    summary: "Pause triggers; keep running work/queue",
    result: "Paused state; this does not stop running sessions.",
  },
  {
    command: "automations.archive",
    summary: "Retire automation; cancel queued work",
    result: "Archived state; notes and run history remain.",
  },
  {
    command: "automations.trigger",
    summary: "Run now; preserve paused state",
    result:
      "Started with run/session IDs, queued, skipped or blocked with the occurrence ID and reason.",
  },
  {
    command: "automations.history",
    summary: "List trigger outcomes/run links",
    result:
      "A bounded page of occurrence metadata and run links, total and nextOffset; no task bodies or transcripts.",
  },
  {
    command: "automations.cancel-run",
    summary: "Stop running automation session",
    result:
      "Run identity after requesting cancellation. If other people are using the run, nothing is stopped; the error names them and says how to confirm.",
  },
  {
    command: "automations.cancel-queued",
    summary: "Cancel queued occurrence",
    result: "Canceled occurrence identity.",
  },
  {
    command: "automations.notes",
    summary: "List an automation’s notes",
    result:
      "Original note previews and source session IDs, newest first. Pass nextBefore as before.",
  },
  {
    command: "automations.read-note",
    summary: "Read an automation’s exact note",
    result: "Original text and source session ID. Pass nextOffset as offset until null.",
  },
] as const;

export const automationSessionToolDescriptions = [
  {
    command: "projects.list",
    summary: "List projects and Project Chat addresses",
    result: "A bounded metadata page of registered Project paths, names, and Project Chat IDs.",
  },
  {
    command: "projects.info",
    summary: "Inspect registered project",
    result: "The registered Project's metadata, without opening it or reading conversations.",
  },
  {
    command: "sessions.create",
    summary: "Launch independent Project Session",
    result:
      "Started Project Session identity and link. This creates no Session Family and does not automatically relay its result to the automation.",
  },
];

export const runNotesToolDescriptions = [
  {
    command: "notes.list",
    summary: "List notes from runs of this automation",
    result:
      "Original note previews and source session IDs, newest first. Pass nextBefore as before.",
  },
  {
    command: "notes.read",
    summary: "Read an exact note from this automation",
    result: "Original text and source session ID. Pass nextOffset as offset until null.",
  },
  {
    command: "notes.write",
    summary: "Save a note for later runs of this automation",
    result: "The saved note's source ID. Cake records the authoring run.",
  },
] as const;
