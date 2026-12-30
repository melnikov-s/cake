import { createContext } from "r-state-tree";

/**
 * Bottom edge of what floats over the native Code and Browser views from above: the terminal, an
 * open menu of the pane's header, or the controls of a widget's recording. The views start below it. Window-local and never persisted.
 */
export const NativeViewTopInsetContext = createContext<number>(0);
