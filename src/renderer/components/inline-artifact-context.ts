import { createContext } from "react";
import type { CanonicalTranscriptBehavior } from "./chat-message";

/** Transcript identity, independent of React/virtualizer mounts and the focused pane. */
export interface TranscriptIdentity {
  readonly conversationId: string;
  readonly partId: string;
  readonly behavior?: CanonicalTranscriptBehavior;
}

/** The message that links to a file, for going on to the other files of its chat. */
export interface LinkedFileOrigin {
  readonly message: TranscriptIdentity;
  /** Which of the message's files it is. */
  readonly file: string;
}

export const InlineArtifactContext = createContext<TranscriptIdentity | undefined>(undefined);
