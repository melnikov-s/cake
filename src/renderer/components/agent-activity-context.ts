import { createContext } from "react";
import type { ChatTranscriptBehavior } from "./chat-transcript-parts";

/** How the chat around the activity pill shows and opens messages. */
export const ChatTranscriptBehaviorContext = createContext<ChatTranscriptBehavior>({});

/** Which updates of a mixed digest to show: a chat and its activity pill each show their own. */
export const UpdateScopeContext = createContext<"all" | "conversation" | "activity">("all");
