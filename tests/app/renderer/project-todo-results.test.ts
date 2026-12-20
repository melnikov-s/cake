import { createStore, mount, observable } from "r-state-tree";
import { afterEach, expect, it, vi } from "vitest";
import * as messages from "../../../src/contracts/conversations/message-reference";
import * as workers from "../../../src/contracts/subagents/subagent-reference";
import {
  emptyProjectTodos,
  type ProjectTodo,
  type ProjectTodoAssociation,
} from "../../../src/contracts/projects/project-todos";
import { ProjectTodosStore } from "../../../src/renderer/stores/ProjectTodosStore";

const source = (ref: string): ProjectTodoAssociation => ({
  kind: "source",
  title: "Evidence",
  ref,
});
const item = (id: string, ...associations: ProjectTodoAssociation[]): ProjectTodo => ({
  id,
  title: id,
  description: "",
  status: "",
  state: "open",
  revision: 1,
  associations,
});
function fixture(items: ProjectTodo[]) {
  const owner = observable({ todos: { ...emptyProjectTodos(), items }, todoCreationRevision: 0 });
  const store = createStore(ProjectTodosStore, {
    list: () => ({ scope: "/project", chat: "Project Chat", owner }),
    pane: () => ({ visible: false, open: vi.fn(), close: vi.fn() }),
    attachTodoContext: vi.fn(),
  });
  return { owner, store };
}
afterEach(() => vi.restoreAllMocks());

it("unions exact and decoded targets once, in list order, and follows live replacements and removals", () => {
  const subagent = { parentSessionId: "parent", handleId: "10000000-0000-4000-8000-000000000001" };
  const attachment = messages.attachmentLink("a", subagent.handleId);
  const a = item("a", source(messages.messageReference("a", "one")), source("https://example.org"));
  const b = item(
    "b",
    { kind: "session", sessionId: "a", title: "direct" },
    source(messages.sessionLink("a")),
  );
  const c = item("c", source(workers.subagentLink("parent", subagent.handleId, "report")));
  const d = item("d", { kind: "subagent", title: "worker", ...subagent });
  const { owner, store } = fixture([a, b, c, d, item("attachment", source(attachment))]);
  using todos = mount(store);
  const message = { sessionId: "a", entryId: "one" };
  expect(todos.itemsForResult({ sessionIds: ["a"] })).toEqual([b]);
  expect(todos.itemsForResult({ message })).toEqual([a]);
  expect(todos.itemsForResult({ message: { ...message, sessionId: "b" } })).toEqual([]);
  expect(todos.itemsForResult({ message: { ...message, entryId: "two" } })).toEqual([]);
  expect(todos.itemsForResult({ subagent: { ...subagent, parentSessionId: "other" } })).toEqual([]);
  const origin = { sessionIds: ["a"], message, subagent, references: ["https://example.org"] };
  expect(todos.itemsForResult(origin)).toEqual([a, b, c, d]);
  expect(todos.itemsForResult({ references: [attachment] }).map((x) => x.id)).toEqual([
    "attachment",
  ]);
  const done = { ...b, state: "done" as const, title: "Updated" };
  owner.todos = { ...owner.todos, items: [done, a] };
  expect(todos.itemsForResult(origin)).toEqual([done, a]);
  owner.todos = { ...owner.todos, items: [item("b", source(messages.sessionLink("new")))] };
  expect(todos.itemsForResult(origin)).toEqual([]);
  expect(todos.itemsForResult({ sessionIds: ["new"] })[0]?.id).toBe("b");
});

it("indexes once across report and card passes, reparsing only new refs (including negative results)", () => {
  const items = Array.from({ length: 64 }, (_, i) =>
    item(String(i), source(messages.sessionLink(String(i))), source(`https://example.org/${i}`)),
  );
  let associationReads = 0;
  for (const todo of items) {
    const links = todo.associations;
    Object.defineProperty(todo, "associations", {
      get() {
        associationReads++;
        return links;
      },
    });
  }
  const { owner, store } = fixture(items);
  using todos = mount(store);
  const sessions = vi.spyOn(messages, "parseSessionLink");
  const subagents = vi.spyOn(workers, "parseSubagentLink");
  const first = todos.itemsForResult({ sessionIds: ["0"] });
  expect(first).toEqual([items[0]]);
  expect(sessions).toHaveBeenCalledTimes(128);
  expect(subagents).toHaveBeenCalledTimes(128);
  associationReads = 0;
  for (let pass = 0; pass < 14; pass++) {
    for (let i = 0; i < 40; i++)
      expect(
        todos.itemsForResult({
          sessionIds: [String(i)],
          message: { sessionId: "chat", entryId: String(i) },
        })[0]?.id,
      ).toBe(String(i));
    expect(todos.itemsForResult({ sessionIds: ["0"] })).toBe(first);
  }
  expect(sessions).toHaveBeenCalledTimes(128);
  expect(subagents).toHaveBeenCalledTimes(128);
  expect(associationReads).toBe(0);
  owner.todos = {
    ...owner.todos,
    items: [...structuredClone(items), item("added", source("cake://session/extra"))],
  };
  expect(todos.itemsForResult({ sessionIds: ["extra"] })[0]?.id).toBe("added");
  expect(sessions).toHaveBeenCalledTimes(129);
  expect(subagents).toHaveBeenCalledTimes(129);
});
