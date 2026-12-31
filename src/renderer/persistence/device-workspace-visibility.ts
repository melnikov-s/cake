import { Option, Schema } from "effect";
import { effect, type StoreSnapshot } from "r-state-tree";
import type { WorkspaceNavigatorStore } from "../stores/WorkspaceNavigatorStore";

const key = "cake.browser.workspace-visibility.v1";
const Visibility = Schema.Struct({
  verticalAccessoryVisible: Schema.Boolean,
  horizontalAccessoryVisible: Schema.Boolean,
});
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Visibility));

/**
 * A new tab starts as this browser last left the Workspace. A reload has the tab's own state; a
 * Home Screen app that was closed has lost that.
 */
export function withDeviceWorkspaceVisibility(
  tab: StoreSnapshot | undefined,
  storage: Storage,
): StoreSnapshot | undefined {
  if (tab?.children?.workspaceNavigatorStore) return tab;
  const saved = Option.getOrUndefined(decode(storage.getItem(key)));
  if (!saved) return tab;
  return {
    ...tab,
    children: { ...tab?.children, workspaceNavigatorStore: { state: { ...saved }, children: {} } },
  };
}

export function keepDeviceWorkspaceVisibility(
  navigator: WorkspaceNavigatorStore,
  storage: Storage,
) {
  return effect(() => {
    const { verticalAccessoryVisible, horizontalAccessoryVisible } = navigator;
    try {
      storage.setItem(
        key,
        JSON.stringify({ verticalAccessoryVisible, horizontalAccessoryVisible }),
      );
    } catch {
      // Storage can be full or blocked. The tab still keeps its own state.
    }
  });
}
