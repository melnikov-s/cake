import { Schema } from "effect";
import type { StoreSnapshot } from "r-state-tree";
import { WorkspaceNavigatorMode } from "../../contracts/application/workspace-navigator-mode";

const isVisibility = Schema.is(Schema.Boolean);
const isMode = Schema.is(WorkspaceNavigatorMode);

/** Starts both orientations with the state that they shared before, before hydration. */
export function migrateWorkspaceVisibility(snapshot: StoreSnapshot): StoreSnapshot {
  const navigator = snapshot.children?.workspaceNavigatorStore;
  if (!navigator || Array.isArray(navigator)) return snapshot;
  const saved = navigator.state ?? {};
  if (!("accessoryVisible" in saved) && !("mode" in saved)) return snapshot;
  const { accessoryVisible, mode, ...state } = saved;
  if (isMode(mode)) {
    state.panelMode ??= mode;
    state.uprightMode ??= mode;
  }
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
