import { Store } from "r-state-tree";
import {
  DEFAULT_TODO_LIST_LAYOUT,
  type ApplicationState,
  type TodoListLayout,
} from "../../contracts/application/application-data";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import { ToastContext } from "./context/ToastContext";

/** The ordered application-state projection keeps this preference in sync across windows. */
export class TodoListLayoutSettingsStore extends Store {
  layout: TodoListLayout = DEFAULT_TODO_LIST_LAYOUT;
  saving = false;

  applyApplicationState(state: ApplicationState) {
    this.layout = state.todoListLayout ?? DEFAULT_TODO_LIST_LAYOUT;
  }

  async setLayout(layout: TodoListLayout) {
    if (this.saving || this.layout === layout) return;
    this.saving = true;
    try {
      await ClientContext.consume(this)!.workspaces.setTodoListLayout(layout, {
        signal: this.signal,
      });
    } catch (error) {
      if (!this.signal.aborted)
        ToastContext.consume(this)?.show({
          tone: "error",
          title: "Could not save to-do layout",
          message: describeError(error).message,
        });
    } finally {
      if (!this.signal.aborted) this.saving = false;
    }
  }
}
