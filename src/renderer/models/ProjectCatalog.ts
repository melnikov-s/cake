import { Model, child, observable, transient } from "r-state-tree";
import type { SessionLanding } from "../../contracts/worktrees/session-landing";
import { Project } from "./Project";

export class ProjectCatalog extends Model {
  @transient readonly runningProjectPaths: string[] = observable([]);
  @transient readonly workingSessionIds: string[] = observable([]);
  @transient readonly workingSubagentIds: string[] = observable([]);
  /** To-dos whose discussion is queued or running, or that a running reply is creating. */
  @transient readonly openedTodoIds: string[] = observable([]);
  /** The to-do or topic that each Project Chat is about now, by project path. */
  @transient currentSubjects: Readonly<Record<string, string>> = {};
  @transient landings: readonly SessionLanding[] = [];
  @transient loaded = false;
  @child(Project) projects: Project[] = observable([]);

  find(path: string) {
    return this.projects.find((project) => project.path === path);
  }
}
