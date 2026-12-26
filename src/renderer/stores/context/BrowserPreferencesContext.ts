import { createContext } from "r-state-tree";
import type { BrowserPreferencesStore } from "../BrowserPreferencesStore";

/** Browser home page and favorites, shared by Browser Mode and Settings. */
export const BrowserPreferencesContext = createContext<BrowserPreferencesStore>();
