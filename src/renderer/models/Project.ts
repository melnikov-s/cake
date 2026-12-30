import { emptyProjectTodos, type ProjectTodos } from "../../contracts/projects/project-todos";
import {
  emptyTodoRecommendations,
  type TodoRecommendations,
} from "../../contracts/projects/todo-recommendations";
import { Model, id, transient } from "r-state-tree";
import {
  defaultProjectSettings,
  defaultProjectWorkflow,
  type ProjectSettings,
  type ProjectWorkflow,
} from "../../contracts/application/application-data";

export class Project extends Model {
  @id path = "";
  name = "";
  addedAt = "";
  lastOpenedAt = "";
  /** The model has a getter of its own: the type of a snapshot cannot express its free JSON. */
  settings: Omit<ProjectSettings, "mergeQueueModel"> = defaultProjectSettings();
  mergeManagerSessionId: string | undefined;
  workflow: ProjectWorkflow = defaultProjectWorkflow();
  todos: ProjectTodos = emptyProjectTodos();
  todoRecommendations: TodoRecommendations = emptyTodoRecommendations();
  get mergeQueueModel() {
    // SAFETY: the settings come whole from the backend. Only their type leaves the model out.
    return (this.settings as ProjectSettings).mergeQueueModel;
  }
  get selectedTodo() {
    return this.todos.items.find(
      (item) => item.id === this.todos.selectedId && item.state === "open" && !item.snoozedUntil,
    );
  }

  /** Live empty-list creation marker; snapshots/hydration never advance it. */
  @transient todoCreationRevision = 0;
}
