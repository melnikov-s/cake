import { Option, Schema } from "effect";
import { splitReferenceNotifications } from "../conversations/reference-notification";
import { splitSessionDigestReminder } from "../cake-chats/session-digest-reminder";
import { ProjectTodo } from "./project-todos";

const block =
  /^<system-reminder>\n(?:Project|Cake) Chat user changes\. [^\n]*\n([^\n]*)\n<\/system-reminder>(?:\n\n|$)/;

/** Only the exact application-owned leading boundary is recognized. */
export function splitProjectTodoReminder(text: string) {
  const match = block.exec(text);
  return match
    ? { text: text.slice(match[0].length), reminder: match[0].trimEnd() }
    : { text, reminder: undefined };
}
const { title, state, attentionReason } = ProjectTodo.fields;
/** Only what is shown. The IDs in this text are short, or full in older transcripts. */
const ProjectTodoSentContext = Schema.Struct({
  selection: Schema.NullOr(Schema.Struct({ title })),
  changes: Schema.Array(
    Schema.TaggedUnion({
      Selection: { selectedId: Schema.NullOr(Schema.String) },
      Attention: { title, needsAttention: Schema.Boolean, attentionReason },
      ItemState: { title, state },
      SessionState: { title: Schema.String, resolved: Schema.Boolean },
    }),
  ),
});

/** Project only the snapshot in this durable input, never the current Project selection. */
export function projectTodoContextPresentation(reminder: string) {
  const payload = block.exec(reminder)?.[1];
  const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(ProjectTodoSentContext))(payload);
  const fallback = reminder.startsWith("<system-reminder>\nCake Chat")
    ? "Cake · Cake Chat changes"
    : "Cake · Project Chat changes";
  if (Option.isNone(parsed)) return { title: fallback, text: "Chat context updated." };
  const { selection, changes } = parsed.value;
  return {
    title: selection ? `To-do · ${selection.title}` : fallback,
    text: [
      ...(selection ? [`Selected to-do: ${JSON.stringify(selection.title)}.`] : []),
      ...changes.map((change) => {
        switch (change._tag) {
          case "SessionState":
            return `Session ${JSON.stringify(change.title)} ${change.resolved ? "resolved" : "restored"}.`;
          case "Attention":
            return `To-do ${JSON.stringify(change.title)} attention ${change.needsAttention ? "enabled" : "dismissed"}${change.attentionReason ? `: ${JSON.stringify(change.attentionReason)}` : "."}`;
          case "ItemState":
            return `To-do ${JSON.stringify(change.title)} ${change.state === "done" ? "completed" : "reopened"}.`;
          case "Selection":
            return change.selectedId ? "To-do selection changed." : "To-do selection cleared.";
        }
      }),
    ].join("\n"),
  };
}

export const ProjectTodoContextReceipt = Schema.Struct({
  sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  token: Schema.String.check(Schema.isUUID(4)),
});
export interface ProjectTodoContextReceipt extends Schema.Schema.Type<
  typeof ProjectTodoContextReceipt
> {}

export function projectTodoReceipt(text: string): ProjectTodoContextReceipt | undefined {
  const payload = block.exec(
    splitSessionDigestReminder(splitReferenceNotifications(text).text).text,
  )?.[1];
  if (!payload) return undefined;
  const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(ProjectTodoContextReceipt))(
    payload,
  );
  return Option.isSome(parsed) ? parsed.value : undefined;
}
