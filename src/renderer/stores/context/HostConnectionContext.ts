import { createContext } from "r-state-tree";
import type { BrowserConnectionStore } from "../BrowserConnectionStore";

export type HostConnection = Pick<
  BrowserConnectionStore,
  "connected" | "uncertainOperation" | "acknowledgeUncertainty"
>;

/** The connection commands are sent over. Absent when the host is always connected. */
export const HostConnectionContext = createContext<HostConnection | undefined>();
