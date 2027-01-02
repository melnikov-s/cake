import { Effect, Stream } from "effect";
import { listActivity } from "../../domain/application/activityHistory";
import { readResourceIncident, readResourceUse } from "../../domain/application/resourceUse";
import { ClientReports } from "../../services/diagnostics/ClientReports";
import { recordActivity } from "../../services/storage/ActivityHistory";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";
import {
  changeCakeAppearance,
  getAppearance,
  observeAppearance,
} from "../../domain/application/appearance";
import { getState, observeState } from "../../domain/application/application";
import * as widgetAttachments from "../../domain/widgets/widgetAttachments";
import * as sourceUpdates from "../../domain/application/sourceUpdates";
import { cakeBuildId } from "../protocol/BackendConnectionRpc";
import { AgentAvailability } from "../../services/pi/AgentAvailability";
import {
  ApplicationRpc,
  WidgetAttachmentMutationError,
  ApplicationSettingsMutationError,
} from "../protocol/ApplicationRpc";

const mutationError = Effect.mapError(
  (cause: unknown) =>
    new WidgetAttachmentMutationError({
      message: cause instanceof Error ? cause.message : String(cause),
    }),
);

export const applicationStateHandlers = ApplicationRpc.of({
  "application.listActivity": listActivity,
  "application.readResourceUse": () => readResourceUse(),
  "application.readResourceIncident": ({ id }) => readResourceIncident(id),
  "application.reportProblem": Effect.fn("ApplicationStateHandlers.reportProblem")(
    function* (report) {
      const { connectionId } = yield* RendererConnection;
      yield* (yield* ClientReports).record(connectionId, report);
    },
  ),
  "application.reportMessage": ({ waitedMs, cancel, ...report }) =>
    Effect.logInfo("Message left a browser", {
      ...report,
      preparingMs: waitedMs.preparing,
      earlierMessageMs: waitedMs.earlierMessage,
      noConnectionMs: waitedMs.noConnection,
      answerMs: waitedMs.answer,
      ...(cancel ? { cancelAfterMs: cancel.afterMs, cancelTookMs: cancel.tookMs } : null),
    }),
  "application.recordActivityNotice": (notice) =>
    recordActivity({ ...notice, id: `window:${notice.id}`.slice(0, 1_024) }),
  "application.respondWindowControl": Effect.fn("Rpc.application.respondWindowControl")(
    ({ controlRequestId, result }) =>
      Effect.gen(function* () {
        const { connectionId } = yield* RendererConnection;
        yield* (yield* RendererRequestCoordinator).respondWindowControl(
          connectionId,
          controlRequestId,
          result,
        );
      }).pipe(
        Effect.mapError(
          (cause) => new ApplicationSettingsMutationError({ message: cause.message }),
        ),
      ),
  ),
  "application.getState": () => getState(),
  "application.observeState": () => Stream.unwrap(observeState()),
  "application.getAppearance": () => getAppearance(),
  "application.observeAppearance": () => Stream.unwrap(observeAppearance()),
  "application.changeAppearance": changeCakeAppearance,
  "application.observeAgentAvailability": () =>
    Stream.unwrap(Effect.map(AgentAvailability, (availability) => availability.changes())),
  "application.observeSourceUpdate": () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { connectionId } = yield* RendererConnection;
        return (yield* sourceUpdates.observe(connectionId)).pipe(
          Stream.map((update) => ({ ...update, buildId: cakeBuildId })),
        );
      }),
    ),
  "application.startSourceUpdate": () => sourceUpdates.start(),
  "application.attachWidget": (input) =>
    widgetAttachments.attach(input).pipe(Effect.asVoid, mutationError),
  "application.setWidgetAttachmentHidden": ({ id, hidden }) =>
    widgetAttachments.setHidden(id, hidden).pipe(Effect.asVoid, mutationError),
  "application.detachWidget": ({ id }) =>
    widgetAttachments.detach(id).pipe(Effect.asVoid, mutationError),
});
