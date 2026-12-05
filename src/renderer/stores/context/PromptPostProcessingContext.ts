import { createContext } from "r-state-tree";

/** Read the application preference when the composer admits a message. */
export const PromptPostProcessingContext = createContext<() => boolean>();
