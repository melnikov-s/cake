import type { CakeMenuDestination } from "../../contracts/desktop/cake-menu";
import type { RootStore } from "../stores/RootStore";

/** The same action for a click in the left bar and for a choice in the Cake menu. */
export function openFromCakeMenu(root: RootStore, destination: CakeMenuDestination) {
  // The menu bar stays usable over this dialog, which would cover what opens.
  if (destination !== "activity-history") root.activityHistoryStore.close();
  switch (destination) {
    case "settings":
      return root.navigationStore.showSettings();
    case "artifacts":
      return root.navigationStore.showArtifactLibrary();
    case "automations":
      return root.navigationStore.showAutomations();
    case "activity-history":
      return root.activityHistoryStore.open();
    case "plan-usage":
      return root.navigationStore.showUsage();
    case "browser-sharing":
      if (root.appShellStore.coversLeftBar) root.navigationStore.returnToWorkbench();
      return root.projectRailStore.setSharingOpen(true);
  }
}
