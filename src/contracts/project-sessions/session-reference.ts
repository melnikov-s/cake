import {
  CAKE_CHAT_REFERENCE,
  CAKE_CHAT_SESSION_ID,
  isCakeChatSideChatId,
  isProjectChatSessionId,
} from "../cake-chats/cake-chat-identity";

export const sessionParentGuidance =
  'sessionId: "parent" resolves recorded provenance at admission: Side Chat → originating conversation; family child → immediate parent; independent task → recorded creator. Permanent chats and legacy sessions without provenance require an explicit target. sessions.send omission means parent; other operations retain their own defaults and permission checks.';

export const sessionTargetDescription =
  "Project Session ID or its last 8 characters, native Side Chat ID, cake-chat, project-chat:<hash>, or parent (the caller's recorded parent).";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const projectChat = /^project-chat:([0-9a-f]{64})$/i;
const suffixPattern = /^[0-9a-f]{8,64}$/i;
const hexOf = (id: string) =>
  uuid.test(id) ? id.replaceAll("-", "").toLowerCase() : projectChat.exec(id)?.[1]?.toLowerCase();

// Cake no longer shows these. Old transcripts and to-dos have them, so they still resolve.
const alternatePattern = /^s[0-9a-z]{7}$/;
export function alternateReference(id: string) {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return "s" + (hash >>> 0).toString(36).padStart(7, "0");
}

/** Whether only a lookup can tell which item this names. A full ID never needs one. */
export const isShortId = (reference: string) =>
  suffixPattern.test(reference) || alternatePattern.test(reference);

/**
 * How agents read the ID of a session, Project Chat, to-do or subagent: its last 8 characters.
 * UUIDv7 IDs begin with a timestamp, so their first characters are often the same. An ID in
 * another format stays as it is. Nothing checks for duplicates here; `resolveShortId` does.
 */
export const shortId = (id: string) => hexOf(id)?.slice(-8) ?? id;

/** `shortId`, with the name that agents know global Cake Chat by. */
export const sessionReference = (sessionId: string) =>
  sessionId === CAKE_CHAT_SESSION_ID ? CAKE_CHAT_REFERENCE : shortId(sessionId);

/**
 * For a transcript, which can name one item by its short ID in one place and by its full ID in
 * another. Gives the full ID if exactly one of these has it, and otherwise the ID as it is.
 */
export function knownIds(ids: Iterable<string>) {
  const full = new Map<string, string | undefined>();
  for (const id of new Set(ids)) {
    const short = shortId(id);
    if (short !== id) full.set(short, full.has(short) ? undefined : id);
  }
  return (id: string) => full.get(id) ?? id;
}

export type ShortIdResolution =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly error: string };

/** Finds the one item that a short ID names. With none or several it fails and never picks one. */
export function resolveShortId(
  reference: string,
  ids: Iterable<string>,
  noun: string,
): ShortIdResolution {
  const suffix = suffixPattern.test(reference) ? reference.toLowerCase() : undefined;
  const matches = new Set<string>();
  for (const id of ids) {
    if (id === reference) return { ok: true, id };
    if (suffix ? hexOf(id)?.endsWith(suffix) : hexOf(id) && alternateReference(id) === reference)
      matches.add(id);
  }
  const [match] = matches;
  if (match === undefined) return { ok: false, error: `Unknown ${noun} reference: ${reference}` };
  if (matches.size === 1) return { ok: true, id: match };
  const listed = [...matches].slice(0, 20).join(", ");
  return {
    ok: false,
    error: `Ambiguous ${noun} reference: ${reference} matches ${matches.size} IDs. Use the full ID: ${listed}`,
  };
}

export type SessionReferenceResolution =
  | { readonly ok: true; readonly sessionId: string }
  | { readonly ok: false; readonly error: string };

/** Full IDs go to the operation's own lookup, even if the roster does not have them. */
export function resolveSessionReference(
  reference: string,
  knownSessionIds: readonly string[],
): SessionReferenceResolution {
  // The emitted Cake Chat label routes to Cake Chat; callers decide whether it is a valid target.
  if (reference === CAKE_CHAT_REFERENCE) return { ok: true, sessionId: CAKE_CHAT_SESSION_ID };
  if (
    knownSessionIds.includes(reference) ||
    uuid.test(reference) ||
    isCakeChatSideChatId(reference) ||
    isProjectChatSessionId(reference)
  )
    return { ok: true, sessionId: reference };
  if (!isShortId(reference)) return { ok: false, error: `Unknown session reference: ${reference}` };
  const found = resolveShortId(
    reference,
    knownSessionIds.filter((id) => id !== CAKE_CHAT_SESSION_ID),
    "session",
  );
  return found.ok ? { ok: true, sessionId: found.id } : found;
}

/** Deep links accept short IDs. The caller looks up any other target itself. */
export function resolveSessionLinkReference(
  reference: string,
  knownSessionIds: readonly string[],
): SessionReferenceResolution {
  return isShortId(reference)
    ? resolveSessionReference(reference, knownSessionIds)
    : { ok: true, sessionId: reference };
}
