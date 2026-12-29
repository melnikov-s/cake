import { batch, Model, observable, transient } from "r-state-tree";
import type { DiscussedTodosUpdate } from "../../contracts/projects/shared-todo-conversation";

/** Which to-dos have messages, from the chat memory that their conversations are read from. */
export class DiscussedTodos extends Model {
  @transient private known = false;
  @transient private readonly ids = observable(new Set<string>());

  apply(update: DiscussedTodosUpdate) {
    batch(() => {
      if (update._tag === "Snapshot") {
        const ids = new Set(update.ids);
        for (const id of this.ids) if (!ids.has(id)) this.ids.delete(id);
        for (const id of ids) this.ids.add(id);
        this.known = true;
        return;
      }
      for (const id of update.added) this.ids.add(id);
      for (const id of update.removed) this.ids.delete(id);
    });
  }

  /** Undefined until the backend has said it once. */
  has(id: string): boolean | undefined {
    return this.known ? this.ids.has(id) : undefined;
  }
}
