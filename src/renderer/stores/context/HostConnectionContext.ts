import { createContext } from "r-state-tree";
import type { ConnectionStore } from "../ConnectionStore";

export type HostConnection = Pick<
  ConnectionStore,
  "connected" | "everConnected" | "whenConnected"
> &
  Partial<Pick<ConnectionStore, "reconnect" | "confirm">>;

/** The connection commands are sent over. Absent when the host is always connected. */
export const HostConnectionContext = createContext<HostConnection | undefined>();
