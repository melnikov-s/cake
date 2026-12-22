import * as notes from "../../domain/automations/automationNotes";
import { Effect, Stream } from "effect";
import { AutomationRpc } from "../protocol/AutomationRpc";
import {
  AutomationError,
  type AutomationDefinition,
} from "../../contracts/automations/automation-data";
import { admitTurnAttachments } from "./AttachmentUploadHandlers";
import * as definitions from "../../domain/automations/automationDefinitions";
import * as runs from "../../domain/automations/automationRuns";
import * as webhooks from "../../domain/automations/githubWebhooks";
const admitTaskAttachments = <A extends { readonly definition: AutomationDefinition }>(input: A) =>
  (input.definition.task.attachments.length
    ? admitTurnAttachments(input.definition.task)
    : Effect.succeed(input.definition.task)
  ).pipe(
    Effect.map((task) => ({ ...input, definition: { ...input.definition, task } })),
    Effect.mapError(
      (cause) =>
        new AutomationError({
          operation: "attachments",
          code: "invalid-configuration",
          message: cause.message,
        }),
    ),
  );

export const automationHandlers = AutomationRpc.of({
  "automations.observe": () => Stream.unwrap(runs.observe()),
  "automations.list": definitions.list,
  "automations.inspect": (input) => definitions.inspect(input.automationId),
  "automations.webhookStatus": (input) => webhooks.webhookStatus(input.automationId),
  "automations.rotateWebhookSecret": (input) => webhooks.rotateWebhookSecret(input.automationId),
  "automations.previewWebhook": (input) =>
    webhooks.previewWebhook(input.automationId, input.event, input.body),
  "automations.create": (input) =>
    admitTaskAttachments(input).pipe(Effect.flatMap(definitions.create)),
  "automations.update": (input) =>
    admitTaskAttachments(input).pipe(Effect.flatMap(definitions.update)),
  "automations.activate": (input) =>
    runs
      .activate(input.automationId, true)
      .pipe(Effect.andThen(definitions.lookup(input.automationId))),
  "automations.pause": (input) => definitions.changeState(input.automationId, { _tag: "paused" }),
  "automations.archive": runs.archive,
  "automations.trigger": (input) => runs.trigger(input.automationId),
  "automations.history": definitions.history,
  "automations.cancelRun": (input) => runs.cancelRun(input.runId, input.confirmSharedRun),
  "automations.notes": ({ automationId, before, limit }) =>
    definitions
      .lookup(automationId)
      .pipe(Effect.flatMap((automation) => notes.list(automation, { before, limit }))),
  "automations.readNote": ({ automationId, sourceId, offset }) =>
    definitions
      .lookup(automationId)
      .pipe(Effect.flatMap((automation) => notes.read(automation, { sourceId, offset }))),
  "automations.cancelQueued": (input) => runs.cancelQueued(input.occurrenceId),
});
