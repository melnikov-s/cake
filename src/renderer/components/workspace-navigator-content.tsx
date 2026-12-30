import { observer, useStore } from "r-state-tree/react";
import { WidgetDirectory } from "./widget-directory";
import { WidgetPaneTitle } from "./widget-pane-title";
import { WidgetArtifact } from "./widget-artifact";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { LoadingState } from "./ui/loading-state";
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
  if (navigator.showingWidget) {
    if (!navigator.visible) return null;
    if (navigator.selectedWidget) return <WidgetTabViewport />;
    const directory = root.widgetDirectoryStore;
    const selected = directory.selected;
    if (!selected) return <WidgetDirectory />;
    const widget = directory.snapshot(selected);
    return (
      <>
        <header className="flex items-center border-b border-hairline-subtle px-2 py-1">
          <WidgetPaneTitle title={selected.title} lineageId={selected.lineageId} />
        </header>
        <div className="mb-(--safe-bottom) min-h-0 min-w-0 flex-1">
          {widget ? (
            <WidgetArtifact
              artifact={widget}
              inlineWidgets={root.inlineWidgetStore}
              stateSessionId={selected.sessionId}
              linkedStateOnly={selected.sessionId !== directory.context?.session?.sessionId}
              fill
            />
          ) : directory.openError ? (
            <Callout variant="error">
              {directory.openError}
              <Button variant="ghost" size="sm" onClick={() => directory.reload()}>
                Retry
              </Button>
            </Callout>
          ) : (
            <LoadingState label={`Loading ${selected.title}`} />
          )}
        </div>
      </>
    );
  }
  if (navigator.mode !== "todos")
    return (
      <ConversationNavigator
        projectPath={navigator.projectPath}
        mine={navigator.mode === "my-sessions"}
      />
    );
  const todos = navigator.todos;
  const { appearance } = root.settingsStore;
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
            className="h-[31px] w-auto shrink-0"
            value={appearance.todoListLayout}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (value === "flat" || value === "project") appearance.setTodoListLayout(value);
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
