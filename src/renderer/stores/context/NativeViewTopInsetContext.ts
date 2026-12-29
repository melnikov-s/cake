import { createContext } from "r-state-tree";

/**
 * Bottom edge of what floats over the native Code and Browser views from above: the terminal or
 * an open menu of the pane's header. The views start below it. Window-local and never persisted.
 */
export const NativeViewTopInsetContext = createContext<number>(0);
