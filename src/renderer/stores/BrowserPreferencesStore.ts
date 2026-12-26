import { Store } from "r-state-tree";
import type { ApplicationState } from "../../contracts/application/application-data";
import type {
  BrowserFavorite,
  BrowserPreferencesChange,
} from "../../contracts/browser/browser-preferences";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import { ToastContext } from "./context/ToastContext";

/**
 * The all-projects home page and favorites; each project's own are in its settings.
 * Follows the application state, so an agent's change shows in every window.
 */
export class BrowserPreferencesStore extends Store {
  homeUrl = "";
  favorites: ReadonlyArray<BrowserFavorite> = [];

  applyApplicationState(state: ApplicationState) {
    this.homeUrl = state.browserHomeUrl ?? "";
    this.favorites = state.browserFavorites ?? [];
  }

  async change(change: BrowserPreferencesChange) {
    try {
      await ClientContext.consume(this)!.workspaces.changeBrowserPreferences(change, {
        signal: this.signal,
      });
    } catch (error) {
      if (!this.signal.aborted)
        ToastContext.consume(this)?.show({
          tone: "error",
          title:
            change._tag === "SetHome"
              ? "Could not save the home page"
              : "Could not change the favorites",
          message: describeError(error).message,
        });
    }
  }
}
