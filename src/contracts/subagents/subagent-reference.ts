import { Option, Schema } from "effect";
import { isShortId } from "../project-sessions/session-reference";

/** Public worker identity. A private Pi session ID is never a navigation target. */
export const SubagentReference = Schema.Struct({
  parentSessionId: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(256),
    Schema.isTrimmed(),
  ),
  handleId: Schema.String.check(Schema.isUUID(4)),
  messageId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256), Schema.isTrimmed()),
  ),
});
export interface SubagentReference extends Schema.Schema.Type<typeof SubagentReference> {}

/** What a link says. Its IDs can be short, so look them up before you compare or store them. */
const SubagentLink = Schema.Struct({
  ...SubagentReference.fields,
  handleId: Schema.Union([
    SubagentReference.fields.handleId,
    Schema.String.check(Schema.makeFilter(isShortId)),
  ]),
});

export function subagentLink(
  parentSessionId: string,
  handleId: string,
  messageId?: string,
): string {
  const conversation = `cake://subagent/${encodeURIComponent(parentSessionId)}/${encodeURIComponent(handleId)}`;
  return messageId ? `${conversation}?message=${encodeURIComponent(messageId)}` : conversation;
}

export function parseSubagentLink(reference: string): SubagentReference | undefined {
  try {
    const url = new URL(reference);
    if (
      url.protocol !== "cake:" ||
      url.hostname !== "subagent" ||
      url.hash ||
      url.username ||
      url.password ||
      url.port
    )
      return;
    if ([...url.searchParams.keys()].some((key) => key !== "message")) return;
    if (url.searchParams.getAll("message").length > 1) return;
    const segments = url.pathname.slice(1).split("/");
    if (segments.length !== 2) return;
    const parsed = Schema.decodeUnknownOption(SubagentLink)({
      parentSessionId: decodeURIComponent(segments[0]!),
      handleId: decodeURIComponent(segments[1]!),
      ...(url.searchParams.has("message") ? { messageId: url.searchParams.get("message") } : null),
    });
    return Option.getOrUndefined(parsed);
  } catch {
    return undefined;
  }
}
