export const SESSION_NAME_UNAVAILABLE = "Session name unavailable";

export function meaningfulSessionTitle(title: string | undefined, sessionId?: string) {
  const name = title?.trim();
  // Older receipts use the ID as a label, or "Task session" for a session with attachments.
  return name &&
    name !== "Task session" &&
    (!sessionId || (name !== sessionId && name !== `Session ${sessionId}`))
    ? name
    : undefined;
}
