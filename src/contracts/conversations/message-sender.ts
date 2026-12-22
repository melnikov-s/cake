import { Option, Schema } from "effect";
import type { IntegrationSender, Json } from "../../integration-sdk";

const NAME_LENGTH = 80;
const ID_LENGTH = 256;

/** Who wrote a user message, in a session that several people use. */
export const MessageSender = Schema.Struct({
  isCurrentUser: Schema.Boolean,
  name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(NAME_LENGTH))),
  id: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(ID_LENGTH))),
});
export interface MessageSender extends Schema.Schema.Type<typeof MessageSender> {}

const text = Schema.is(Schema.String);
const reported = Schema.decodeUnknownOption(
  Schema.Struct({
    isCurrentUser: Schema.Boolean,
    name: Schema.optional(Schema.Unknown),
    id: Schema.optional(Schema.Unknown),
  }),
);

/**
 * Other people choose these names. Keep one visible line: no line breaks, no invisible or
 * direction-changing characters, no towers of accents, and no more than fits a label.
 */
function visibleLine(value: string, limit: number) {
  const line = value
    .slice(0, limit * 8)
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/[\p{Cf}\p{Cs}]/gu, "")
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
  if (line.length <= limit) return line;
  let short = "";
  for (const character of line) {
    if (short.length + character.length >= limit) break;
    short += character;
  }
  return `${short.trimEnd()}…`;
}

/** An unusable sender is dropped, never the message that carried it. */
export function readMessageSender(
  sender: IntegrationSender | Json | undefined,
): MessageSender | undefined {
  const value = Option.getOrUndefined(reported(sender));
  if (!value) return undefined;
  const name = text(value.name) ? visibleLine(value.name, NAME_LENGTH) : "";
  const id = text(value.id) ? visibleLine(value.id, ID_LENGTH) : "";
  return {
    isCurrentUser: value.isCurrentUser,
    ...(name ? { name } : null),
    ...(id ? { id } : null),
  };
}

const folded = (name: string) => name.toLocaleLowerCase();

/**
 * What to call each person. A name that would mislead gets more: the ID, when two people share
 * the name or someone else calls themselves "You".
 */
export function senderLabels(senders: Iterable<MessageSender>) {
  const people = new Map<string, Set<string>>([["you", new Set(["current user"])]]);
  for (const { name, id, isCurrentUser } of senders) {
    if (!name) continue;
    const sharing = people.get(folded(name)) ?? new Set();
    sharing.add(isCurrentUser ? "current user" : (id ?? ""));
    people.set(folded(name), sharing);
  }
  return ({ name, id }: MessageSender) => {
    if (!name) return id ?? "Someone else";
    if ((people.get(folded(name))?.size ?? 0) < 2) return name;
    return `${name} (${id ?? "not you"})`;
  };
}
