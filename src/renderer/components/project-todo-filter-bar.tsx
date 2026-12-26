import { observer } from "r-state-tree/react";
import type { ProjectTodoFilter, ProjectTodosStore } from "../stores/ProjectTodosStore";
import { FilterBar } from "./ui/filter-bar";

const FILTERS: ReadonlyArray<{
  readonly id: ProjectTodoFilter;
  readonly label: string;
  readonly countKey: "all" | "needsMe" | "running" | "idle";
}> = [
  { id: "all", label: "All", countKey: "all" },
  { id: "needs_me", label: "Needs me", countKey: "needsMe" },
  { id: "running", label: "Running", countKey: "running" },
  { id: "idle", label: "Idle", countKey: "idle" },
];

export const ProjectTodoFilterBar = observer(function ProjectTodoFilterBar({
  store,
}: {
  store: ProjectTodosStore;
}) {
  const counts = store.filterCounts;
  if (counts.all === 0 && store.filter === "all") return null;
  return (
    <FilterBar
      label="Filter to-dos"
      className="border-b border-hairline-subtle px-3 pb-2"
      items={FILTERS.map(({ id, label, countKey }) => ({ id, label, count: counts[countKey] }))}
      value={store.filter}
      onValueChange={(filter) => store.setFilter(filter)}
    />
  );
});
