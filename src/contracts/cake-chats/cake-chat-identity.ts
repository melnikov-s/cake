/** Stable identity of the global conversation, never a task Project Session. */
export const CAKE_CHAT_SESSION_ID = "ca4ec4a7-0000-4000-8000-000000000001";

/** Explicit agent-facing shorthand for global Cake Chat, independent of sender provenance. */
export const CAKE_CHAT_REFERENCE = "cake-chat";

export const PROJECT_CHAT_PREFIX = "project-chat:";
export const isProjectChatSessionId = (sessionId: string) =>
  /^project-chat:[a-f0-9]{64}$/.test(sessionId);
export const isCakeChatSessionId = (sessionId: string) =>
  sessionId === CAKE_CHAT_SESSION_ID || isProjectChatSessionId(sessionId);

/** The Project Chat row for an intentional task handoff, addressed by its admission receipt. */
export const taskDiscussionPartId = (turnId: string) => `task-discussion-${turnId}`;

const SIDE_CHAT_SEPARATOR = ":side-chat:";
export const cakeChatSideChatParentId = (sessionId: string | undefined) => {
  const parent = sessionId?.split(SIDE_CHAT_SEPARATOR)[0];
  return parent && isCakeChatSessionId(parent) && sessionId !== parent ? parent : undefined;
};

/**
 * The address of a side chat from before chat memory, when a fork in the chat's own database had
 * a number. Cake lists such a side chat and can close it, but no longer opens it.
 */
export const cakeChatSideChatSessionId = (
  conversationId: number,
  parentSessionId = CAKE_CHAT_SESSION_ID,
) => `${parentSessionId}${SIDE_CHAT_SEPARATOR}${conversationId}`;

const cakeChatSideChatConversationId = (sessionId: string | undefined) => {
  const parent = cakeChatSideChatParentId(sessionId);
  if (!parent || !sessionId) return undefined;
  const id = Number(sessionId.slice(parent.length + SIDE_CHAT_SEPARATOR.length));
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
};

/** Address of a side chat whose dialogue is in chat memory. It stays the same while the ordinary
 * sessions it runs on change. */
export const memorySideChatId = (chatId: string, id: string = crypto.randomUUID()) =>
  `${chatId}${SIDE_CHAT_SEPARATOR}${id}`;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isMemorySideChatId = (sessionId: string | undefined) => {
  const parent = cakeChatSideChatParentId(sessionId);
  return (
    parent !== undefined &&
    sessionId !== undefined &&
    uuid.test(sessionId.slice(parent.length + SIDE_CHAT_SEPARATOR.length))
  );
};
/** A permanent chat's side chat from before chat memory. Cake refuses every request to open it. */
export const isRetiredSideChat = (thread: {
  readonly parentSessionId: string;
  readonly sidecarSessionId?: string | undefined;
}) => isCakeChatSessionId(thread.parentSessionId) && !isMemorySideChatId(thread.sidecarSessionId);
/** A side chat of a permanent chat, whatever it runs on. */
export const isCakeChatSideChatId = (sessionId: string | undefined) =>
  cakeChatSideChatConversationId(sessionId) !== undefined || isMemorySideChatId(sessionId);
/** A Project Chat, the global Cake Chat or a side chat of one. */
export const isPermanentChatId = (sessionId: string) =>
  isCakeChatSessionId(sessionId) || isCakeChatSideChatId(sessionId);
