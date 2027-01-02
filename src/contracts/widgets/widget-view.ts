import { Schema } from "effect";
import { ArtifactRuntimeTool } from "../artifacts/artifact-runtime-descriptor";
import { MAX_USER_IMAGES, WidgetPictureName } from "./widget-message";

/** Where Cake shows a widget. */
export const WidgetSurface = Schema.Literals([
  "chat",
  "artifacts",
  "widgets",
  "fullscreen",
  "window",
]);
export type WidgetSurface = typeof WidgetSurface.Type;

/** Cake's own controls (Stop, Fullscreen, own window, close) use glyphs that are not listed here. */
const widgetActionIcons = [
  "check",
  "copy",
  "edit",
  "erase",
  "hand",
  "info",
  "link",
  "microphone",
  "move",
  "pause",
  "play",
  "plus",
  "refresh",
  "remove",
  "search",
  "send",
  "settings",
  "star",
  "undo",
  "voice",
  "zoom-in",
  "zoom-out",
] as const;
export type WidgetActionIcon = (typeof widgetActionIcons)[number];

const MAX_ACTIONS = 12;
export const MAX_CHAT_IMAGES = 20;
const MAX_TOOLS = 32;
const MAX_TOOLS_JSON = 65_536;
const MAX_TOOL_RESULT_JSON = 1_000_000;

const requestId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));
/** One visible line. Invisible and direction-changing characters could disguise a label. */
const line = (maximum: number) =>
  Schema.String.check(
    Schema.isMaxLength(maximum),
    Schema.makeFilter(
      (value) =>
        (value.trim() !== "" && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) ||
        "must be one line of visible text",
    ),
  );

/** What Cake's own controls say. Beside them, the same words would pass for Cake's. */
const cakeControl =
  /^(stop|discard|update|update widget)$|\b(stop|discard|end|exit)\b.*\b(recording|voice mode)\b/;
const actionLabel = line(40).check(
  Schema.makeFilter(
    (value) =>
      // Compatibility forms cover look-alikes such as full-width letters. Symbols imitate icons.
      !cakeControl.test(
        value
          .normalize("NFKD")
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim(),
      ) ||
      "is the name of a Cake control; name what this widget does, for example “Finish minutes”",
  ),
);

const WidgetAction = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[\w.:-]{1,64}$/)),
  label: actionLabel,
  description: Schema.optional(line(200)),
  icon: Schema.optional(Schema.Literals(widgetActionIcons)),
  /** A text says why. */
  disabled: Schema.optional(Schema.Union([Schema.Boolean, line(200)])),
  pressed: Schema.optional(Schema.Boolean),
  prominent: Schema.optional(Schema.Boolean),
});
export interface WidgetAction extends Schema.Schema.Type<typeof WidgetAction> {}

const WidgetActions = Schema.Array(WidgetAction).check(
  Schema.isMaxLength(MAX_ACTIONS),
  Schema.makeFilter(
    (actions) =>
      new Set(actions.map(({ id }) => id)).size === actions.length || "action IDs must be unique",
  ),
);
export const decodeWidgetActions = Schema.decodeUnknownResult(WidgetActions);

const isPictureName = Schema.is(WidgetPictureName);
/** What the Markdown calls a picture. One without a name counts from 1. */
export const widgetPictureName = (image: Blob, index: number) =>
  image instanceof File ? image.name : `image-${index + 1}.png`;

/** A picture that the chat got with an earlier turn. It can go with another one as it is. */
const EarlierPicture = Schema.Struct({
  turn: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  name: WidgetPictureName,
});
export interface EarlierPicture extends Schema.Schema.Type<typeof EarlierPicture> {}

const WidgetChatMessage = Schema.Struct({
  /** The widget keeps it for a retry. Cake delivers one ID to one chat at most once. */
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  text: Schema.String.check(Schema.isMaxLength(100_000)),
  images: Schema.Array(Schema.instanceOf(Blob)).check(Schema.isMaxLength(MAX_CHAT_IMAGES)),
  /** Absent for plain text, which the user sees exactly as the agent gets it. */
  format: Schema.optional(Schema.Literal("markdown")),
  /** Pictures for the Markdown that the agent does not get. */
  userImages: Schema.optional(
    Schema.Array(Schema.instanceOf(File)).check(Schema.isMaxLength(MAX_USER_IMAGES)),
  ),
  /** Pictures for the agent that did not change since that turn. Only in voice mode. */
  repeatImages: Schema.optional(
    Schema.Array(EarlierPicture).check(Schema.isMaxLength(MAX_CHAT_IMAGES)),
  ),
}).check(
  Schema.makeFilter(
    ({ text, images }) => text.trim() !== "" || images.length > 0 || "needs text or an image",
  ),
  Schema.makeFilter(({ format, images, userImages = [], repeatImages = [] }) => {
    if (images.length + repeatImages.length > MAX_CHAT_IMAGES)
      return `more than ${MAX_CHAT_IMAGES} pictures for the agent`;
    if (!format)
      return (
        !(userImages.length || repeatImages.length) ||
        "only Markdown can show userImages and repeatImages"
      );
    const names = [
      ...[...images, ...userImages].map(widgetPictureName),
      ...repeatImages.map(({ name }) => name),
    ];
    const wrong = names.find((name) => !isPictureName(name));
    if (wrong !== undefined)
      return `the picture name “${wrong}” needs letters, digits and ._- and an ending such as .png`;
    return new Set(names).size === names.length || "each picture needs its own name";
  }),
);
export interface WidgetChatMessage extends Schema.Schema.Type<typeof WidgetChatMessage> {}
export const decodeWidgetChatMessage = Schema.decodeUnknownResult(WidgetChatMessage);

/** Tools that run in the open view, described like the tools of a widget's backend. */
export const WidgetViewTools = Schema.Array(ArtifactRuntimeTool).check(
  Schema.isMaxLength(MAX_TOOLS),
  Schema.makeFilter(
    (tools) =>
      new Set(tools.map(({ name }) => name)).size === tools.length || "tool names must be unique",
  ),
  Schema.makeFilter(
    (tools) =>
      JSON.stringify(tools).length <= MAX_TOOLS_JSON ||
      `the tools take more than ${MAX_TOOLS_JSON} characters of JSON`,
  ),
);
export const decodeWidgetViewTools = Schema.decodeUnknownResult(WidgetViewTools);

/** A call from the backend to one open view. */
export const WidgetViewToolCall = Schema.Struct({
  callId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  view: Schema.String,
  name: Schema.String,
  input: Schema.Json,
});
export interface WidgetViewToolCall extends Schema.Schema.Type<typeof WidgetViewToolCall> {}

const WidgetViewToolValue = Schema.Json.check(
  Schema.makeFilter(
    (value) =>
      JSON.stringify(value).length <= MAX_TOOL_RESULT_JSON ||
      `more than ${MAX_TOOL_RESULT_JSON} characters of JSON`,
  ),
);
export const decodeWidgetViewToolValue = Schema.decodeUnknownResult(WidgetViewToolValue);
export const WidgetViewToolResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), value: Schema.Json }),
  Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
]);
export type WidgetViewToolResult = typeof WidgetViewToolResult.Type;

export const widgetViewInputError = (subject: string, error: Schema.SchemaError) =>
  `Invalid ${subject}: ${error.message.replace(/\s*\n\s*/g, " ").slice(0, 500)}`;

const envelope = { source: Schema.Literal("cake-inline-widget"), token: Schema.String };
/** The payloads stay unknown here, so that invalid input gets an answer and not silence. */
export const WidgetViewMessage = Schema.Union([
  /** The bridge of a new document, before any code of the widget runs. */
  Schema.Struct({ ...envelope, type: Schema.Literal("view-opened") }),
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("view-actions"),
    value: Schema.Struct({ id: requestId, actions: Schema.Unknown }),
  }),
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("view-action-failed"),
    value: Schema.Struct({ id: requestId, error: Schema.String }),
  }),
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("view-dictation"),
    value: Schema.Struct({
      id: requestId,
      action: Schema.Literals(["start", "pause", "resume", "stop", "cancel"]),
    }),
  }),
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("view-voice-mode"),
    value: Schema.Struct({ id: requestId }),
  }),
  /** The user is in the middle of something, so the turn waits a little. */
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("view-voice-mode-hold"),
    value: Schema.Boolean,
  }),
  /** The widget's message for one turn, or why it has none. */
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("view-voice-mode-turn"),
    value: Schema.Union([
      Schema.Struct({ id: requestId, ok: Schema.Literal(true), message: Schema.Unknown }),
      Schema.Struct({ id: requestId, ok: Schema.Literal(false), error: Schema.String }),
    ]),
  }),
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("view-fullscreen"),
    value: Schema.Struct({ id: requestId }),
  }),
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("view-send"),
    value: Schema.Struct({ id: requestId, message: Schema.Unknown }),
  }),
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("view-tools"),
    value: Schema.Struct({ id: requestId, tools: Schema.Unknown }),
  }),
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("view-tool-result"),
    value: Schema.Union([
      Schema.Struct({ id: requestId, ok: Schema.Literal(true), result: Schema.Unknown }),
      Schema.Struct({ id: requestId, ok: Schema.Literal(false), error: Schema.String }),
    ]),
  }),
]);
export type WidgetViewMessage = Schema.Schema.Type<typeof WidgetViewMessage>;
