import { Model, child, observable, transient } from "r-state-tree";
import type { SessionLanding } from "../../contracts/worktrees/session-landing";
import { Project } from "./Project";

export class ProjectCatalog extends Model {
  @transient readonly runningProjectPaths: string[] = observable([]);
  @transient readonly workingSessionIds: string[] = observable([]);
  @transient readonly workingSubagentIds: string[] = observable([]);
  /** To-dos opened in a chat whose message waits in its queue or is being answered. */
  @transient readonly openedTodoIds: string[] = observable([]);
  @transient landings: readonly SessionLanding[] = [];
  @transient loaded = false;
  @child(Project) projects: Project[] = observable([]);

  find(path: string) {
    return this.projects.find((project) => project.path === path);
  }
}
