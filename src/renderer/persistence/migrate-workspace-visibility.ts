import { Schema } from "effect";
import type { StoreSnapshot } from "r-state-tree";

const isVisibility = Schema.is(Schema.Boolean);

/** Starts both orientations with the state that they shared before, before hydration. */
export function migrateWorkspaceVisibility(snapshot: StoreSnapshot): StoreSnapshot {
  const navigator = snapshot.children?.workspaceNavigatorStore;
  if (!navigator || Array.isArray(navigator) || !("accessoryVisible" in (navigator.state ?? {})))
    return snapshot;
  const { accessoryVisible, ...state } = navigator.state ?? {};
  if (isVisibility(accessoryVisible)) {
    state.verticalAccessoryVisible ??= accessoryVisible;
    state.horizontalAccessoryVisible ??= accessoryVisible;
  }
  return {
    ...snapshot,
    children: {
      ...snapshot.children,
      workspaceNavigatorStore: { ...navigator, state },
    },
  };
}
