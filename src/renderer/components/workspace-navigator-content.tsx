import { observer, useStore } from "r-state-tree/react";
import { WidgetTabViewport } from "./widget-tab-viewport";
import { RootStore } from "../stores/RootStore";
import { ConversationNavigator } from "./conversation-navigator";
import { ProjectTodoFilterBar } from "./project-todo-filter-bar";
import { TodoArchiveBar } from "./todo-archive-bar";
import { ProjectTodosPanel } from "./project-todos-panel";
import { Select } from "./ui/select";
import { SearchInput } from "./ui/search-input";

/** The same workspace navigation content in chat and tool workspaces. */
export const WorkspaceNavigatorContent = observer(function WorkspaceNavigatorContent() {
  const root = useStore(RootStore);
  const navigator = root.workspaceNavigatorStore;
  if (navigator.showingWidget) return <WidgetTabViewport />;
  if (navigator.mode !== "todos")
    return (
      <ConversationNavigator
        projectPath={navigator.projectPath}
        mine={navigator.mode === "my-sessions"}
      />
    );
  const todos = navigator.todos;
  const layout = root.settingsStore.todoList;
  return todos ? (
    <>
      <div className="flex flex-wrap items-center gap-2 px-3.5 pt-3 pb-2 [&_svg]:size-3">
        <SearchInput
          label="Search to-dos"
          placeholder={
            todos.archive.expanded
              ? "Search open and completed…"
              : todos.isAggregate
                ? "Search…"
                : "Search titles, updates, or reasons…"
          }
          value={todos.query}
          onValueChange={(query) => todos.setQuery(query)}
          className="min-w-0 flex-1 basis-28"
          inputClassName="h-[31px] rounded-[9px] border-hairline-subtle bg-recessed shadow-none focus-visible:border-accent/35 focus-visible:ring-accent/15"
        />
        {todos.isAggregate && (
          <Select
            aria-label="To-do list layout"
            aria-disabled={layout.saving}
            className="h-[31px] w-auto shrink-0"
            value={layout.layout}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (value === "flat" || value === "project") void layout.setLayout(value);
            }}
          >
            <option value="flat">Flat list</option>
            <option value="project">Group by project</option>
          </Select>
        )}
      </div>
      <ProjectTodoFilterBar store={todos} />
      <div className="min-h-0 flex-1 overflow-hidden">
        <ProjectTodosPanel store={todos} />
      </div>
      <TodoArchiveBar store={todos} />
    </>
  ) : (
    <div className="p-4 text-sm text-muted-foreground">
      {root.listsLoading ? "Loading…" : "No to-dos."}
    </div>
  );
});
