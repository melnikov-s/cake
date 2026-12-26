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

/** Fields a session restores by itself when nothing was saved for it. */
const untouchedSessionFields = new Map([
  ["presentationMode", '"normal"'],
  ["workspaceChatSidebarVisible", "true"],
  ["localDraft", '""'],
  ["text", '""'],
  ["attachments", "[]"],
  ["annotations", "[]"],
]);

/** Any field or value not listed above keeps the entry. */
const isUntouched = (snapshot: StoreSnapshot): boolean =>
  Object.entries(snapshot.state ?? {}).every(
    ([field, value]) =>
      value === undefined || untouchedSessionFields.get(field) === JSON.stringify(value),
  ) &&
  Object.values(snapshot.children ?? {}).every((child) =>
    [child].flat().every((item) => !item || isUntouched(item)),
  );

/** A visited session without a draft or preference has nothing to restore beyond its target. */
export function withoutUntouchedProjectSessions(snapshot: StoreSnapshot) {
  const children = registryOf(snapshot)?.children;
  if (children && Array.isArray(children.sessions))
    children.sessions = children.sessions.filter((session) => session && !isUntouched(session));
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
