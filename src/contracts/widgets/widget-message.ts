import { Schema } from "effect";
import { TaskInputReference } from "../conversations/task-input";
import { WidgetItemOrigin } from "./widget-composer-item";

/** Close-ups and other pictures that only the user gets. */
export const MAX_USER_IMAGES = 50;

/** The Markdown names a picture by its file name, so the name is one plain word. */
export const WidgetPictureName = Schema.String.check(
  Schema.isPattern(/^[\w-][\w.-]{0,95}\.(?:png|jpe?g|gif|webp)$/i),
);

/**
 * What Cake knows about a message that a widget wrote in Markdown. The message itself has one text,
 * which the agent gets as it is. Cake shows it rendered, with pictures only from this list.
 */
export const WidgetMessage = Schema.Struct({
  widget: WidgetItemOrigin,
  /** Whose stored inputs have the pictures. A fork shows them from here too. */
  sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  pictures: Schema.Array(
    Schema.Struct({
      name: Schema.String.check(Schema.isMaxLength(512)),
      reference: TaskInputReference,
      /** The agent did not get it. */
      userOnly: Schema.optionalKey(Schema.Literal(true)),
    }),
  ).check(Schema.isMaxLength(20 + MAX_USER_IMAGES)),
});
export interface WidgetMessage extends Schema.Schema.Type<typeof WidgetMessage> {}

/**
 * Tags that Cake, or the program of an agent, takes out of a message again before showing it. In a
 * widget's text they would hide what the agent received. A guide's tag would make the text look like
 * advice that Cake adds.
 */
const envelopeTags =
  /<(?=\/?(?:cake-(?!action\b)|system-reminder|widget-guide\b|command-|local-command-|skill\b))/gi;

/** Every widget message in Markdown starts with this. Its reader must not render it as its own Markdown. */
const noteStart = "<!-- From the widget “";
export const isWidgetMessageText = (text: string) => text.startsWith(noteStart);
/** What the widget wrote, for a session that is called by its first message. */
export const withoutWidgetNote = (text: string) =>
  isWidgetMessageText(text) ? text.slice(text.indexOf("-->") + 3).trim() : text;

/** The one text of the message, for the agent and for the user. */
export function widgetMessageText(input: {
  readonly widget: WidgetItemOrigin;
  readonly markdown: string;
  readonly userImages: readonly string[];
}) {
  const { widget, markdown, userImages } = input;
  const title = widget.title?.replace(/\s+/g, " ").trim() || widget.lineageId;
  const note = [
    `${noteStart}${title.replaceAll("-->", "→")}” (cake://artifact/${widget.lineageId}@r${widget.revision}).`,
    "The user sees this message rendered, without comments like this one.",
    ...(userImages.length
      ? [`These pictures are only for the user and are not attached: ${userImages.join(", ")}.`]
      : []),
  ].join(" ");
  return `${note} -->\n\n${markdown.trim()}`.replace(envelopeTags, "&lt;");
}
