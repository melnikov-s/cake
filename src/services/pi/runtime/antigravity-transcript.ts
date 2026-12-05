import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { Option, Schema } from "effect";
import type { UiPart } from "../../../contracts/conversations/session-contract";
const startedType = "cake.antigravity.start/v1";
export const antigravityResponseType = "cake.antigravity.reply/v1";
const responseType = antigravityResponseType;
const toolSegment = Schema.Struct({
  type: Schema.Literal("tool"),
  title: Schema.String.check(Schema.isMaxLength(256)),
  status: Schema.Literals(["running", "success", "error", "interrupted"]),
  locations: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
});
const segment = Schema.Union([Schema.Literal("text"), toolSegment]);
const detailsSchema = Schema.Struct({
  id: Schema.String.check(Schema.isUUID(4)),
  sessionId: Schema.NonEmptyString,
  cwd: Schema.String,
  scope: Schema.optionalKey(Schema.Literals(["project-chat", "global-chat"])),
  resumeId: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(1024))),
  status: Schema.Literals(["connecting", "new", "resumed", "no-resume", "resume-unavailable"]),
  ending: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  segments: Schema.Array(segment).check(Schema.isMaxLength(300)),
});
export type AntigravityTurnDetails = typeof detailsSchema.Type;
type Details = AntigravityTurnDetails;
const acceptedSchema = Schema.Struct({ id: detailsSchema.fields.id });
const readDetails = (details: unknown) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(detailsSchema)(details));
function readAccepted(entry: Extract<SessionEntry, { type: "custom" }>) {
  return Option.getOrUndefined(Schema.decodeUnknownOption(acceptedSchema)(entry.data));
}

function project(details: Details, texts: readonly string[]): UiPart[] {
  let textIndex = 0;
  return [
    ...details.segments.flatMap((part, index): UiPart[] => {
      const id = `agy-${details.id}-${index}`;
      if (part === "text") {
        const text = texts[textIndex++];
        return text ? [{ id, kind: "text", role: "assistant", status: "complete", text }] : [];
      }
      return [
        {
          id,
          kind: "tool",
          name: `Antigravity · ${part.title}`,
          state: part.status === "running" ? "interrupted" : part.status,
          input: part.locations ?? "",
        },
      ];
    }),
    ...(details.ending
      ? [
          {
            id: `agy-${details.id}-ending`,
            kind: "notice" as const,
            tone: "warning" as const,
            title: "Antigravity turn ended",
            detail: details.ending,
          },
        ]
      : []),
  ];
}

/** ACP reply is a supported Pi CustomMessage, not an AssistantMessage with
 * fabricated API, usage or signed blocks. The text section is tagged for the
 * next Pi provider; only Cake projects it as externally authored assistant UI.
 */
export function antigravityParts(entry: SessionEntry) {
  if (entry.type !== "custom_message" || entry.customType !== responseType) return undefined;
  const details = readDetails(entry.details);
  if (!details || typeof entry.content === "string") return [];
  const texts = entry.content
    .slice(1)
    .flatMap((block) => (block.type === "text" ? [block.text] : []));
  return project(details, texts).map((part) =>
    part.kind === "text" && details.scope === "project-chat"
      ? { ...part, entryId: entry.id }
      : part,
  );
}

export const hasAntigravityAdmission = (entries: readonly SessionEntry[], turnId: string) =>
  entries.some(
    (entry) =>
      entry.type === "custom" &&
      entry.customType === startedType &&
      readAccepted(entry)?.id === turnId,
  );

export function interruptedAntigravityParts(entries: readonly SessionEntry[]): UiPart[] {
  const ended = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "custom_message" || entry.customType !== responseType) continue;
    const id = readDetails(entry.details)?.id;
    if (id) ended.add(id);
  }
  return entries.flatMap((entry) => {
    if (entry.type !== "custom" || entry.customType !== startedType) return [];
    const id = readAccepted(entry)?.id;
    return id && !ended.has(id)
      ? [
          {
            id: `agy-${id}-ending`,
            kind: "notice",
            tone: "warning",
            title: "Antigravity turn interrupted",
            detail: "No final reply was recorded. Cake did not restart the turn.",
          },
        ]
      : [];
  });
}
