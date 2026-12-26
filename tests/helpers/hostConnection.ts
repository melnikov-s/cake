import { createStore, mount } from "r-state-tree";
import { ConnectionStore } from "../../src/renderer/stores/ConnectionStore";

/** A window's connection to Cake, which a test opens and drops. */
export function hostConnection(connected = true) {
  const connection = mount(createStore(ConnectionStore, {}));
  connection.connectionChanged(connected);
  return connection;
}
