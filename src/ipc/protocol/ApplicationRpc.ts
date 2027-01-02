import { Schema } from "effect";
import {
  AppearanceChange,
  AppearanceChangeError,
  CakeAppearance,
} from "../../contracts/application/appearance";
import {
  ActivityHistoryError,
  ActivityNotice,
  ActivityPage,
  ActivityQuery,
} from "../../contracts/application/activity-history";
import {
  ResourceIncidentError,
  ResourceIncidentReport,
  ResourceUse,
} from "../../contracts/application/resource-use";
import { SourceUpdate } from "../../contracts/application/source-update";
import { ClientReport } from "../../contracts/diagnostics/client-report";
import { MessageReport } from "../../contracts/diagnostics/message-report";
import { WindowControlResponse } from "../../contracts/application/window-control";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  RendererApplicationProjection,
  RendererApplicationState,
} from "../../contracts/application/application-data";
import { AgentAvailabilitySnapshot } from "../../contracts/pi/agent-availability-data";
import { widgetAttachmentContracts } from "../../contracts/widgets/widget-attachment";

export class WidgetAttachmentMutationError extends Schema.TaggedError<WidgetAttachmentMutationError>()(
  "WidgetAttachmentMutationError",
  { message: Schema.String },
) {}

export class ApplicationSettingsMutationError extends Schema.TaggedError<ApplicationSettingsMutationError>()(
  "ApplicationSettingsMutationError",
  { message: Schema.String },
) {}

export const ApplicationRpc = RpcGroup.make(
  Rpc.make("application.listActivity", {
    payload: ActivityQuery,
    success: ActivityPage,
    error: ActivityHistoryError,
  }),
  Rpc.make("application.readResourceUse", { success: ResourceUse }),
  Rpc.make("application.readResourceIncident", {
    payload: { id: Schema.String },
    success: ResourceIncidentReport,
    error: ResourceIncidentError,
  }),
  Rpc.make("application.reportProblem", { payload: ClientReport, success: Schema.Void }),
  Rpc.make("application.reportMessage", { payload: MessageReport, success: Schema.Void }),
  Rpc.make("application.recordActivityNotice", { payload: ActivityNotice, success: Schema.Void }),
  Rpc.make("application.respondWindowControl", {
    payload: { controlRequestId: Schema.String, result: WindowControlResponse },
    success: Schema.Void,
    error: ApplicationSettingsMutationError,
  }),
  Rpc.make("application.getState", { success: RendererApplicationState }),
  Rpc.make("application.observeState", { success: RendererApplicationProjection, stream: true }),
  Rpc.make("application.getAppearance", { success: CakeAppearance }),
  Rpc.make("application.observeAppearance", { success: CakeAppearance, stream: true }),
  Rpc.make("application.changeAppearance", {
    payload: AppearanceChange,
    success: CakeAppearance,
    error: AppearanceChangeError,
  }),
  Rpc.make("application.observeAgentAvailability", {
    success: AgentAvailabilitySnapshot,
    stream: true,
  }),
  Rpc.make("application.observeSourceUpdate", {
    // A page compares the build with the one it first connected to, and loads a new one.
    success: Schema.Struct({ ...SourceUpdate.fields, buildId: Schema.String }),
    stream: true,
  }),
  Rpc.make("application.startSourceUpdate", { success: Schema.Void }),
  Rpc.make("application.attachWidget", {
    payload: widgetAttachmentContracts[0].inputSchema,
    success: Schema.Void,
    error: WidgetAttachmentMutationError,
  }),
  Rpc.make("application.setWidgetAttachmentHidden", {
    payload: { id: Schema.String, hidden: Schema.Boolean },
    success: Schema.Void,
    error: WidgetAttachmentMutationError,
  }),
  Rpc.make("application.detachWidget", {
    payload: { id: Schema.String },
    success: Schema.Void,
    error: WidgetAttachmentMutationError,
  }),
);
