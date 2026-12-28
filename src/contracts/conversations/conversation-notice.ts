/** Errors about the chat or its queue. They are the user's to see, whichever turn they follow. */
export const chatProblemNoticeId = "chat-problem";
export const queueUnsentNoticeId = "cake-queue-unsent";
export const backgroundLostNoticeId = "cake-background-lost";
export const abortCleanupNoticeId = "abort-cleanup";
export const restartRecoveryNoticeId = "restart-recovery";
export const commandErrorNoticeId = (itemId: string) => `command-error-${itemId}`;

const conversationNotices = new Set([
  chatProblemNoticeId,
  queueUnsentNoticeId,
  backgroundLostNoticeId,
  abortCleanupNoticeId,
  restartRecoveryNoticeId,
]);

/** Not the failure of the turn before it. */
export const isConversationNotice = (id: string) =>
  conversationNotices.has(id) || id.startsWith(commandErrorNoticeId(""));
