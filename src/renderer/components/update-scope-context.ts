import { createContext } from "react";

/** Which updates of a mixed digest to show: a chat and its background work each show their own. */
export const UpdateScopeContext = createContext<"all" | "conversation" | "background">("all");
