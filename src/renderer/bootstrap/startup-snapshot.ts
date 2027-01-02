import type { StoreSnapshot } from "r-state-tree";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import { withoutEarlierAppearance } from "../../contracts/application/earlier-appearance";
import { boundSavedHistory } from "../persistence/bound-saved-history";
import { withKnownPresentationModes } from "../persistence/known-presentation-modes";
import { migrateCaptureShortcut } from "../persistence/migrate-capture-shortcut";
import { migrateNavigation } from "../persistence/migrate-navigation";
import { migrateWorkspaceSidebarWidths } from "../persistence/migrate-workspace-sidebar-widths";
import { migrateWorkspaceVisibility } from "../persistence/migrate-workspace-visibility";

/**
 * Start with a safe Global Chat fallback. The main desktop validates the remembered workspace
 * before rendering; browser addresses and the drop-down overlay choose their own destinations.
 */
export function startupSnapshot(
  saved: StoreSnapshot | undefined,
  keepPanel = false,
): StoreSnapshot {
  const snapshot = withKnownPresentationModes(
    boundSavedHistory(
      migrateCaptureShortcut(
        migrateWorkspaceVisibility(
          migrateWorkspaceSidebarWidths(migrateNavigation(withoutEarlierAppearance(saved ?? {}))),
        ),
      ),
    ),
  );
  const shell = snapshot.children?.appShellStore;
  const collection = snapshot.children?.cakeChatCollectionStore;
  const navigator = snapshot.children?.workspaceNavigatorStore;
  // These are singular @child Stores, not keyed child arrays.
  if (Array.isArray(shell) || Array.isArray(collection) || Array.isArray(navigator))
    throw new Error("Invalid startup navigation snapshot");
  const layout = collection?.children?.sessionLayoutStore;
  if (Array.isArray(layout)) throw new Error("Invalid Cake Chat layout snapshot");
  const shellState = { ...shell?.state };
  delete shellState.workspace;
  if (keepPanel || shellState.returnWorkspace !== "project-sessions")
    delete shellState.returnWorkspace;
  delete shellState.coveringSurface;
  const retainedHistory = layout?.state?.history;
  const history = Array.isArray(retainedHistory) ? [...retainedHistory] : [];
  if (history.at(-1) !== CAKE_CHAT_SESSION_ID) history.push(CAKE_CHAT_SESSION_ID);
  return {
    ...snapshot,
    children: {
      ...snapshot.children,
      // Normal launch deliberately resets the accessory's selection, not its visibility, its size
      // or any conversation data. Explicit navigation after mount remains authoritative.
      workspaceNavigatorStore: {
        state: {
          ...navigator?.state,
          ...(keepPanel ? null : { panelMode: "todos", uprightMode: "todos" }),
        },
        children: navigator?.children ?? {},
      },
      appShellStore: {
        state: shellState,
        children: shell?.children ?? {},
      },
      cakeChatCollectionStore: {
        state: collection?.state ?? {},
        children: {
          ...collection?.children,
          sessionLayoutStore: {
            state: { ...layout?.state, history, historyCursor: history.length - 1 },
            children: layout?.children ?? {},
          },
        },
      },
    },
  };
}
