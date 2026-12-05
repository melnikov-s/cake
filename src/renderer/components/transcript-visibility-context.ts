import { createContext } from "react";

/** A replacement pane keeps the covered UI mounted for draft and scroll continuity. */
export const TranscriptVisibilityContext = createContext(true);
