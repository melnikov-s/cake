import type { StoreChildSnapshot, StoreSnapshot } from "r-state-tree";

const registryOf = (snapshot: StoreSnapshot) => {
  const registry = snapshot.children?.sessionRegistry;
  return registry && !Array.isArray(registry) ? registry : undefined;
};

/** r-state-tree drops unmatched keyed snapshots when a child array first reconciles. */
export function parkProjectSessionSnapshots(snapshot: StoreSnapshot): StoreSnapshot {
  const registry = registryOf(snapshot);
  const sessions = registry?.children?.sessions;
  if (!registry || !Array.isArray(sessions)) return snapshot;
  const children = { ...registry.children };
  delete children.sessions;
  const parked = Array.isArray(registry.state?.parkedSessions) ? registry.state.parkedSessions : [];
  return {
    ...snapshot,
    children: {
      ...snapshot.children,
      sessionRegistry: {
        ...registry,
        state: {
          ...registry.state,
          parkedSessions: [...parked, ...sessions.filter((child) => child?.key !== undefined)],
        },
        children,
      },
    },
  };
}

/** Keep the on-disk shape shared with Saved Draft extraction and fork-preview filtering. */
export function serializeParkedProjectSessions(snapshot: StoreSnapshot) {
  const registry = registryOf(snapshot);
  const state = registry?.state;
  if (!registry || !state || !Array.isArray(state.parkedSessions)) return;
  // SAFETY: This in-memory field comes from SessionRegistryStore’s parked child snapshots.
  const parked = state.parkedSessions as StoreChildSnapshot[];
  delete state.parkedSessions;
  if (!parked.length) return;
  const children = (registry.children ??= {});
  children.sessions = [...parked, ...(Array.isArray(children.sessions) ? children.sessions : [])];
}
