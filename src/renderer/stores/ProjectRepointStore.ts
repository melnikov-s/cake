import { Store } from "r-state-tree";
import { ClientContext } from "./context/ClientContext";
import { describeError } from "../lib/error-details";

/**
 * Owns the "Change Project Folder" dialog. Main validates and records the move, then
 * relaunches Cake so the move applies while nothing is running.
 */
export class ProjectRepointStore extends Store {
  projectPath: string | undefined;
  newPath: string | undefined;
  busy = false;
  error: string | undefined;
  /** A headless server cannot relaunch itself; the move applies when its operator restarts it. */
  restartRequired = false;

  private get client() {
    return ClientContext.consume(this)!;
  }

  open(projectPath: string) {
    this.projectPath = projectPath;
    this.newPath = undefined;
    this.busy = false;
    this.error = undefined;
    this.restartRequired = false;
  }

  close() {
    if (this.busy) return;
    this.projectPath = undefined;
  }

  async chooseFolder() {
    this.error = undefined;
    try {
      const path = await this.client.electron.chooseProject({ signal: this.signal });
      if (path && !this.signal.aborted) this.newPath = path;
    } catch (error) {
      if (!this.signal.aborted) this.error = describeError(error).message;
    }
  }

  async apply() {
    const { projectPath, newPath } = this;
    if (!projectPath || !newPath || this.busy) return;
    this.busy = true;
    this.error = undefined;
    try {
      const result = await this.client.workspaces.repointProject(projectPath, newPath, {
        signal: this.signal,
      });
      if (!this.signal.aborted) this.restartRequired = result.restart === "pending";
    } catch (error) {
      if (!this.signal.aborted) this.error = describeError(error).message;
    } finally {
      if (!this.signal.aborted) this.busy = false;
    }
  }
}
