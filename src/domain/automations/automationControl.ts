import * as notes from "./automationNotes";
import { Effect, Schema, Struct } from "effect";
import {
  AutomationSessionInvocation,
  type AutomationAgentTrigger,
} from "../../contracts/automations/agent-automations";
import { resolveCondition } from "../triggers/agentConditions";
import { AutomationRecords } from "../../services/automations/AutomationRecords";
import { ApplicationState } from "../../services/storage/ApplicationState";
import * as projectSessionCreation from "../project-sessions/projectSessionCreation";
import * as projects from "../projects/projects";
import { cakeModelCatalog, resolveCakeModelSelection } from "../model-presets/cake-model-selection";
import type { AutomationInspection } from "../../contracts/automations/automation-control";
import { AutomationError } from "../../contracts/automations/automation-data";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import type { Attachment } from "../../contracts/conversations/session-contract";
import * as definitions from "./automationDefinitions";
import * as runs from "./automationRuns";
import { toJsonValue } from "../../utils/to-json-value";

const forwardInputs = Effect.fn("Automations.forwardInputs")(function* (
  callerSessionId: string | undefined,
  attachments: readonly Attachment[],
) {
  const inputs = yield* TaskInputStorage;
  const parts = yield* Effect.forEach(attachments, (attachment) =>
    Effect.gen(function* () {
      if (attachment.kind !== "input") return [attachment];
      if (!callerSessionId)
        return yield* definitions.automationError(
          "forwardInputs",
          "Forwarding task inputs requires an actual calling Session.",
        );
      const grants = yield* inputs.authorizeForward(callerSessionId, [attachment.id]);
      return grants.map((reference) => ({
        kind: "forwarded-input" as const,
        name: attachment.name,
        reference,
      }));
    }),
  );
  return parts.flat();
});

/** Agent inspection stays metadata-only; task text has its own bounded read. */
function inspectMetadata(info: AutomationInspection) {
  const automation = info.automation;
  return {
    id: automation.id,
    state: automation.state,
    createdAt: automation.createdAt,
    updatedAt: automation.updatedAt,
    nextScheduledAt: automation.nextScheduledAt,
    triggerState: automation.triggerState,
    activity: info.activity,
    definition: {
      ...automation.definition,
      task: {
        configuration: automation.definition.task.configuration,
        promptCharacters: automation.definition.task.prompt.length,
        attachments: automation.definition.task.attachments.map((item) => ({
          kind: item.kind,
          name: "name" in item ? item.name : "Annotation",
        })),
      },
    },
  };
}

export const invoke = Effect.fn("Automations.agentControl")(
  function* (
    command: string,
    input: JsonValue,
    callerSessionId?: string,
    /** Where the caller itself can run commands. */
    commandDirectory?: string,
  ) {
    const completeTrigger = (trigger: AutomationAgentTrigger) =>
      trigger._tag === "Condition"
        ? resolveCondition(trigger.condition, {
            ...(callerSessionId === undefined ? null : { sessionId: callerSessionId }),
            ...(commandDirectory === undefined ? null : { commandDirectory }),
          }).pipe(Effect.map((condition) => ({ _tag: "Condition" as const, condition })))
        : Effect.succeed(trigger);
    const invocation = yield* Schema.decodeUnknownEffect(AutomationSessionInvocation)(
      { name: command, arguments: input },
      { onExcessProperty: "error" },
    );
    switch (invocation.name) {
      case "automations.notes": {
        const { automationId, before, limit } = invocation.arguments;
        return toJsonValue({
          ok: true,
          command,
          ...(yield* notes.list(yield* definitions.lookup(automationId), { before, limit })),
        });
      }
      case "automations.read-note": {
        const { automationId, sourceId, offset } = invocation.arguments;
        return toJsonValue({
          ok: true,
          command,
          ...(yield* notes.read(yield* definitions.lookup(automationId), { sourceId, offset })),
        });
      }
      case "notes.list":
      case "notes.read":
      case "notes.write": {
        if (!callerSessionId)
          return yield* definitions.automationError(
            "notes",
            "Notes require an actual automation run.",
          );
        const run = yield* runs.runForSession(callerSessionId);
        if (run.reportOnly)
          return yield* definitions.automationError(
            "notes",
            "Report-only runs cannot access automation notes.",
          );
        const automation = yield* definitions.lookup(run.automationId);
        const result =
          invocation.name === "notes.list"
            ? yield* notes.list(automation, invocation.arguments)
            : invocation.name === "notes.read"
              ? yield* notes.read(automation, invocation.arguments)
              : yield* notes.write(automation, invocation.arguments.text, run.sessionId);
        return toJsonValue({ ok: true, command, ...result });
      }
      case "projects.list":
        return toJsonValue({
          ok: true,
          command,
          ...(yield* projects.listForAgent(invocation.arguments)),
        });
      case "projects.info":
        return toJsonValue({
          ok: true,
          command,
          ...(yield* projects.infoForAgent(invocation.arguments)),
        });
      case "sessions.create": {
        if (!callerSessionId)
          return yield* definitions.automationError(
            "createSession",
            "An automation run Session is required.",
          );
        const run = yield* runs.runForSession(callerSessionId);
        const occurrence = (yield* AutomationRecords)
          .snapshot()
          .occurrences.find((item) => item.id === run.occurrenceId);
        if (!occurrence)
          return yield* definitions.automationError(
            "createSession",
            "The automation run occurrence is missing.",
            "unavailable",
          );
        const input = invocation.arguments;
        const application = (yield* ApplicationState).snapshot();
        const model = yield* Effect.try({
          try: () =>
            resolveCakeModelSelection(
              input.model,
              cakeModelCatalog(application),
              occurrence.definition.task.configuration,
            ),
          catch: (cause) =>
            definitions.automationError(
              "createSession",
              cause instanceof Error ? cause.message : String(cause),
            ),
        });
        return toJsonValue(
          yield* Effect.scoped(
            projectSessionCreation.createPrompted({
              ...input,
              projectPath: input.workspacePath,
              model,
              source: {
                sessionId: callerSessionId,
                kind: "automation-session",
                title: occurrence.definition.name,
                workingDirectory: run.workingDirectory,
              },
              senderWorkingDirectory: run.workingDirectory,
              resultDelivery: "ignore",
            }),
          ),
        );
      }
      case "automations.list": {
        const page = yield* definitions.list(invocation.arguments);
        return toJsonValue({
          ok: true,
          command,
          ...page,
          // A reason can repeat external prompt content, so only the history has it, filtered.
          items: page.items.map(({ lastRun, ...item }) => ({
            ...item,
            ...(lastRun ? { lastRun: Struct.omit(lastRun, ["reason"]) } : null),
          })),
        });
      }
      case "automations.inspect":
        return toJsonValue({
          ok: true,
          command,
          automation: inspectMetadata(
            yield* definitions.inspect(invocation.arguments.automationId),
          ),
        });
      case "automations.read-task": {
        const automation = yield* definitions.lookup(invocation.arguments.automationId);
        const offset = invocation.arguments.offset ?? 0;
        const text = automation.definition.task.prompt;
        if (offset > text.length)
          return yield* definitions.automationError(
            "readTask",
            "Offset exceeds the saved task length.",
          );
        const slice = text.slice(offset, offset + (invocation.arguments.maxChars ?? 4_000));
        return toJsonValue({
          ok: true,
          command,
          automationId: automation.id,
          text: slice,
          offset,
          totalChars: text.length,
          nextOffset: offset + slice.length < text.length ? offset + slice.length : null,
        });
      }
      case "automations.create": {
        const definition = invocation.arguments.definition;
        const automation = yield* definitions.create({
          ...invocation.arguments,
          definition: {
            ...definition,
            trigger: yield* completeTrigger(definition.trigger),
            task: {
              ...definition.task,
              attachments: yield* forwardInputs(callerSessionId, definition.task.attachments),
            },
          },
        });
        return toJsonValue({
          ok: true,
          command,
          automation: inspectMetadata(yield* definitions.inspect(automation.id)),
        });
      }
      case "automations.update": {
        const current = yield* definitions.lookup(invocation.arguments.automationId);
        const changes = invocation.arguments.changes;
        const automation = yield* definitions.update({
          automationId: current.id,
          definition: {
            ...current.definition,
            ...changes,
            trigger: changes.trigger
              ? yield* completeTrigger(changes.trigger)
              : current.definition.trigger,
            task: {
              ...current.definition.task,
              ...changes.task,
              attachments:
                changes.task?.attachments === undefined
                  ? current.definition.task.attachments
                  : yield* forwardInputs(callerSessionId, changes.task.attachments),
            },
          },
        });
        return toJsonValue({
          ok: true,
          command,
          automation: inspectMetadata(yield* definitions.inspect(automation.id)),
        });
      }
      case "automations.activate":
        yield* runs.activate(invocation.arguments.automationId);
        return toJsonValue({
          ok: true,
          command,
          automation: inspectMetadata(
            yield* definitions.inspect(invocation.arguments.automationId),
          ),
        });
      case "automations.pause":
        yield* definitions.changeState(invocation.arguments.automationId, { _tag: "paused" });
        return toJsonValue({
          ok: true,
          command,
          automation: inspectMetadata(
            yield* definitions.inspect(invocation.arguments.automationId),
          ),
        });
      case "automations.archive": {
        const automation = yield* runs.archive(invocation.arguments);
        return toJsonValue({
          ok: true,
          command,
          automation: inspectMetadata(yield* definitions.inspect(automation.id)),
        });
      }
      case "automations.trigger":
        return toJsonValue({
          ok: true,
          command,
          result: yield* runs.trigger(invocation.arguments.automationId, {
            _tag: "Manual",
            ...(callerSessionId ? { requestedBySessionId: callerSessionId } : null),
          }),
        });
      case "automations.cancel-run":
        yield* runs.cancelRun(invocation.arguments.runId, invocation.arguments.confirmSharedRun);
        return toJsonValue({ ok: true, command, runId: invocation.arguments.runId });
      case "automations.cancel-queued":
        yield* runs.cancelQueued(invocation.arguments.occurrenceId);
        return toJsonValue({ ok: true, command, occurrenceId: invocation.arguments.occurrenceId });
      case "automations.history": {
        const page = yield* definitions.history(invocation.arguments);
        return toJsonValue({
          ok: true,
          command,
          ...page,
          // Provider diagnostics can echo the external prompt. Keep them on the
          // management surface, not in history shared with tool-enabled agents.
          runs: page.runs.map((run) =>
            run.reportOnly && "reason" in run.status
              ? { ...run, status: { _tag: run.status._tag, finishedAt: run.status.finishedAt } }
              : run,
          ),
          occurrences: page.occurrences.map(({ definition, source, ...occurrence }) => ({
            ...occurrence,
            name: definition.name,
            // Ordinary agent tools receive delivery metadata, not external prompt content.
            source:
              source._tag === "Webhook"
                ? {
                    _tag: source._tag,
                    deliveryId: source.deliveryId,
                    event: source.data.event,
                    action: source.data.action,
                    repository: source.data.repository,
                    pullRequest: source.data.pullRequest,
                  }
                : source,
          })),
        });
      }
    }
  },
  Effect.mapError((cause) =>
    cause instanceof AutomationError
      ? cause
      : new AutomationError({ operation: "control", code: "unavailable", message: cause.message }),
  ),
);
