import { Schema } from "effect";
import { jsonObjectSchema, type JsonValue } from "../serialization/json-contract";
import {
  CAKE_CHAT_REFERENCE,
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatConversationId,
} from "../cake-chats/cake-chat-identity";

export const sessionParentGuidance =
  'sessionId: "parent" resolves recorded provenance at admission: Side Chat → originating conversation; Companion → invoking context; family child → immediate parent; independent task → recorded creator. Permanent chats and legacy sessions without provenance require an explicit target. sessions.send omission means parent; other operations retain their own defaults and permission checks.';

export const sessionTargetDescription =
  "Project Session ID or suffix, native Side Chat ID, cake-chat, project-chat:<hash>, or parent (the caller's recorded parent).";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const shortReference = /^([0-9a-f]{8,64})$/i;
const hex = (id: string) => id.replaceAll("-", "").toLowerCase();
const referenceHex = (id: string) =>
  uuid.test(id) ? hex(id) : /^project-chat:([0-9a-f]{64})$/i.exec(id)?.[1]?.toLowerCase();

// A disjoint namespace keeps existing long suffixes valid. Resolve against
// the authorized roster even if the original suffix collision later disappears.
const alternatePattern = /^s[0-9a-z]{7}$/;
export function alternateReference(id: string) {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return "s" + (hash >>> 0).toString(36).padStart(7, "0");
}

/** Agent-facing identity only. UUIDv7 prefixes are not sufficiently distinctive. */
export function sessionReference(sessionId: string, knownSessionIds: readonly string[]): string {
  if (sessionId === CAKE_CHAT_SESSION_ID) return CAKE_CHAT_REFERENCE;
  const value = referenceHex(sessionId);
  if (!value) return sessionId;
  const suffix = value.slice(-8);
  const others = knownSessionIds.filter((id) => id !== sessionId && id !== CAKE_CHAT_SESSION_ID);
  if (!others.some((id) => id === suffix || referenceHex(id)?.endsWith(suffix))) return suffix;
  const alternate = alternateReference(sessionId);
  return others.some((id) => id === alternate || alternateReference(id) === alternate)
    ? sessionId
    : alternate;
}

export type SessionReferenceResolution =
  | { readonly ok: true; readonly sessionId: string }
  | { readonly ok: false; readonly error: string };

/** Canonical UUID/Project Chat addresses route to authoritative existence checks even if discovery is stale.
 * Short references never select the first match or search outside the discovered roster. */
export function resolveSessionReference(
  reference: string,
  knownSessionIds: readonly string[],
): SessionReferenceResolution {
  // The emitted Cake Chat label routes to Cake Chat; callers decide whether it is a valid target.
  if (reference === CAKE_CHAT_REFERENCE) return { ok: true, sessionId: CAKE_CHAT_SESSION_ID };
  if (
    knownSessionIds.includes(reference) ||
    uuid.test(reference) ||
    cakeChatSideChatConversationId(reference) !== undefined ||
    /^project-chat:[0-9a-f]{64}$/.test(reference)
  )
    return { ok: true, sessionId: reference };
  const suffix = shortReference.exec(reference)?.[1]?.toLowerCase();
  const alternate = alternatePattern.test(reference);
  if (!alternate && !suffix) return { ok: false, error: `Unknown session reference: ${reference}` };
  const matches = [...new Set(knownSessionIds)].filter(
    (id) =>
      id !== CAKE_CHAT_SESSION_ID &&
      (suffix
        ? referenceHex(id)?.endsWith(suffix)
        : referenceHex(id) && alternateReference(id) === reference),
  );
  const [match] = matches;
  if (matches.length === 1 && match !== undefined) return { ok: true, sessionId: match };
  return {
    ok: false,
    error:
      matches.length === 0
        ? `Unknown session reference: ${reference}`
        : `Ambiguous session reference: ${reference}; use a longer suffix or the canonical session ID`,
  };
}

/** Deep links accept emitted bare suffixes.
 * Any other target is passed through unchanged for the caller's authoritative lookup. */
export function resolveSessionLinkReference(
  reference: string,
  knownSessionIds: readonly string[],
): SessionReferenceResolution {
  if (knownSessionIds.includes(reference)) return { ok: true, sessionId: reference };
  if (shortReference.test(reference) || alternatePattern.test(reference))
    return resolveSessionReference(reference, knownSessionIds);
  return { ok: true, sessionId: reference };
}

const identityKey = (key: string) =>
  /SessionIds?$/.test(key) || key === "sessionId" || key === "sessionIds";
const audienceKey = (key: string) => key === "audience";

/** Project only identity fields, never user text, paths, family IDs, or message/thread IDs.
 * Without an authoritative roster, retain canonical IDs rather than guessing unique suffixes.
 * Cake Chat's fixed label needs no roster and always round-trips to its permanent identity.
 */
export function projectSessionReferences(
  value: JsonValue,
  knownSessionIds?: readonly string[],
): JsonValue {
  const visit = (item: JsonValue, key = ""): JsonValue => {
    if (Schema.is(Schema.String)(item)) {
      if (!identityKey(key) && !audienceKey(key)) return item;
      if (item === CAKE_CHAT_SESSION_ID) return CAKE_CHAT_REFERENCE;
      return knownSessionIds ? sessionReference(item, knownSessionIds) : item;
    }
    if (Array.isArray(item)) return item.map((child) => visit(child, key));
    if (!Schema.is(jsonObjectSchema)(item)) return item;
    return Object.fromEntries(
      Object.entries(item).map(([name, child]) => [name, visit(child, name)]),
    );
  };
  return visit(value);
}
