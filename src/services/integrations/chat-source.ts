import type { ExplicitCakeModelSelection } from "../../contracts/model-presets/cake-model-selection";

/** Given to an ordinary session that a permanent chat or one of its side chats runs on. */
export interface ChatSourceRuntime {
  /** The chat's address. Tools know the session by it, because the session can be replaced. */
  readonly address: string;
  /**
   * Everything Cake adds to the system prompt, sent as it is on every open. Text that is composed
   * again could differ, and any difference throws away the prompt cache of the whole session.
   * Left out for a fork, which keeps the prompt it was copied with.
   */
  readonly instructions?: string;
  /** Whether the agent has the file editing tools. */
  readonly editsFiles: boolean;
  /** Why the agent may only read at the moment, or undefined. Asked before a tool runs. */
  readonly refusal: () => Promise<string | undefined>;
  /**
   * Asked after each step of a reply that has more to do. If it answers true, the reply ends
   * there and the chat finishes it in a new session. Integrations that manage their own context
   * during a reply never ask.
   */
  readonly continueElsewhere: (usedTokens: number) => boolean;
  /** Chooses the chat's model. The session itself keeps the one it has. */
  readonly setModel: (model: ExplicitCakeModelSelection) => Promise<void>;
}
