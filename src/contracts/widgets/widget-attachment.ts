import { Schema } from "effect";
import { ArtifactLineageId } from "../artifacts/artifact-lineage";

export const WidgetSlot = Schema.Literals(["top", "bottom", "left", "right", "tab"]).annotate({
  description:
    "top/bottom/left/right for chat placement; tab for a full Workspace pane with the same target applicability",
});
export type WidgetSlot = typeof WidgetSlot.Type;

export const WidgetTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["global", "project-chats", "project-sessions"]) }),
  Schema.Struct({
    kind: Schema.Literal("session"),
    sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }),
]);
export type WidgetTarget = typeof WidgetTarget.Type;

/**
 * Placement references an existing instance; it never copies its state or starts a runtime.
 * Attachment is what permits the instance's backend runtime and schedules to run (WidgetRunGate).
 */
export const WidgetAttachment = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  lineageId: ArtifactLineageId,
  target: WidgetTarget,
  slot: WidgetSlot,
  order: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  hidden: Schema.Boolean,
});
export interface WidgetAttachment extends Schema.Schema.Type<typeof WidgetAttachment> {}

export const widgetAttachmentContracts = [
  {
    command: "widgets.attach",
    summary: "Attach an existing widget to chat slots or a scope-preserving Workspace tab",
    inputSchema: Schema.Struct({
      id: WidgetAttachment.fields.id,
      lineageId: ArtifactLineageId,
      target: WidgetTarget,
      slot: WidgetSlot,
      order: Schema.optionalKey(WidgetAttachment.fields.order),
    }),
  },
  {
    command: "widgets.detach",
    summary:
      "Remove a widget attachment; its backend runtime and schedules stop until it is attached again (saved state and schedule configuration are kept)",
    inputSchema: Schema.Struct({ id: WidgetAttachment.fields.id }),
  },
  {
    command: "widgets.attachments",
    summary: "List widget attachments",
    inputSchema: Schema.Struct({}),
  },
] as const;

export function widgetAppliesTo(
  target: WidgetTarget,
  sessionId: string,
  kind: "project-chat" | "project-session" | "cake-chat" | "automation-session",
) {
  switch (target.kind) {
    case "global":
      return true;
    case "project-chats":
      return kind === "project-chat";
    case "project-sessions":
      return kind === "project-session";
    case "session":
      return target.sessionId === sessionId;
  }
}

/** Widgets may use Cake tools, but cannot grant capabilities or change their own applicability. */
export const isWidgetCommand = (command: string) =>
  !(
    widgetAttachmentContracts.some(
      (contract) => contract.command === command && command !== "widgets.attachments",
    ) ||
    [
      "settings.integrations.install",
      "settings.integrations.update",
      "settings.integrations.remove",
      "settings.integrations.set-enabled",
      "settings.integrations.set-icon",
      "settings.widgets.install",
      "settings.widgets.remove",
      "settings.mcp.update",
      "settings.mcp.native",
      "settings.providers.login",
      "settings.providers.logout",
      "settings.desktop.sharing",
    ].includes(command)
  );

export function assertWidgetCommand(command: string) {
  if (!isWidgetCommand(command))
    throw new Error(
      `Widgets cannot invoke ${command}; attachment and permission management belong to users and agents`,
    );
}
