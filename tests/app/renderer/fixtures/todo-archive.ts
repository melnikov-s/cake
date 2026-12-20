import { vi } from "vitest";
import type { ProjectTodo, ProjectTodos } from "../../../../src/contracts/projects/project-todos";
import type { Client } from "../../../../src/renderer/client/Client";

/** Keep legacy fixture setup readable while projecting only live work to the renderer. */
export function activeProjection(todos: ProjectTodos): ProjectTodos {
  const archived = todos.items.filter((item) => item.state === "done");
  return {
    ...todos,
    items: todos.items.filter((item) => item.state === "open"),
    ...(archived.length
      ? { archiveRevision: JSON.stringify(archived.map(({ id, revision }) => [id, revision])) }
      : {}),
  };
}

export function todoArchive(read: (scope: string) => readonly ProjectTodo[]) {
  const archive = vi.fn<Client["projectTodos"]["archive"]>(
    async ({ scope, offset = 0, limit = 20, query }) => {
      const matches = read(scope).filter(
        (item) =>
          item.state === "done" &&
          (!query ||
            [item.title, item.description, item.attentionReason].some((text) =>
              text?.toLowerCase().includes(query.toLowerCase()),
            )),
      );
      return {
        items: matches.slice(offset, offset + limit),
        total: matches.length,
        offset,
        nextOffset: limit && offset + limit < matches.length ? offset + limit : null,
      };
    },
  );
  const lookup = vi.fn<Client["projectTodos"]["lookup"]>(async ({ scope, ids }) =>
    read(scope).filter((item) => ids.includes(item.id)),
  );
  return { archive, lookup };
}
