import { createContext } from "r-state-tree";

/** Told which conversation the user sent a message in, from any composer or by voice. */
export const SentMessageContext =
  createContext<(conversationId: string, sent: "composer" | "answer") => void>();
