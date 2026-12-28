import { expect, it } from "vitest";
import { Schema } from "effect";
import { fullProjectTodos } from "../helpers/projectTodoHarness";
import guide from "../../../docs/agent/chat-todos.md?raw";
import {
  emptyProjectTodos,
  projectTodoBaseline,
  PROJECT_TODO_AUTO_COMPLETION_RULE,
  PROJECT_TODO_CREATION_RULE,
  PROJECT_TODO_CLOSING_RULE,
  PROJECT_TODO_DESCRIPTION_GUIDANCE,
  PROJECT_TODO_LINK_GUIDANCE,
  PROJECT_TODO_ATTENTION_GUIDANCE,
} from "../../../src/contracts/projects/project-todos";
import { createProjectTodoOperations } from "../../../src/domain/projects/project-todo-operations";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
const unused = async () => {
  throw Error("Help must not access/mutate state");
};
const registry = new CakeOperationRegistry(
  createProjectTodoOperations({
    select: unused,
    list: unused,
    read: unused,
    create: unused,
    update: unused,
    updateMany: unused,
  }),
);
it("keeps self-contained lifecycle, writing and attention rules in both baselines", () => {
  for (const chat of ["Cake Chat", "Project Chat"] as const) {
    const baseline = projectTodoBaseline(emptyProjectTodos(), chat);
    for (const rule of [
      PROJECT_TODO_AUTO_COMPLETION_RULE,
      PROJECT_TODO_CREATION_RULE,
      PROJECT_TODO_CLOSING_RULE,
      PROJECT_TODO_DESCRIPTION_GUIDANCE,
      PROJECT_TODO_ATTENTION_GUIDANCE,
    ])
      expect(baseline.split(rule)).toHaveLength(2);
  }
});
it("shares one creation rule across the baseline, help and guide", () => {
  expect(guide).toContain(PROJECT_TODO_CREATION_RULE);
  expect(registry.operationHelp("todos.create")).toContain(PROJECT_TODO_CREATION_RULE);
});
it("retains bounded admission-time previews independently of list page sizes", () => {
  const todos = fullProjectTodos();
  const baseline = projectTodoBaseline({
    ...todos,
    items: todos.items.map((item) => ({
      ...item,
      description: "d".repeat(300),
      status: "s".repeat(300),
    })),
  });
  expect(baseline.match(/"descriptionPreview":/g)).toHaveLength(20);
  expect(baseline).toContain(`"descriptionPreview":"${"d".repeat(240)}"`);
  expect(baseline).toContain(`"statusPreview":"${"s".repeat(240)}"`);
  expect(baseline).not.toContain('"title":"Task 20"');
});

it("describes explicit archive access without adding completed work to the open preview", () => {
  const list = fullProjectTodos();
  const preview = projectTodoBaseline({
    ...list,
    items: list.items.map((item, index) =>
      index === 0 ? { ...item, title: "Archived title", state: "done" } : item,
    ),
  });
  expect(preview).not.toContain("Archived title");
  expect(preview).not.toContain("doneCount");
  for (const text of [preview, registry.operationHelp("todos.list")]) {
    expect(text).toContain("state=done");
    expect(text).toContain("state=all");
  }
});

it("shares exact link, attention and description rules in mutation help", () => {
  for (const command of ["todos.create", "todos.update", "todos.update-many"]) {
    expect(registry.operationHelp(command)).toContain(PROJECT_TODO_LINK_GUIDANCE);
    expect(registry.operationHelp(command)).toContain(PROJECT_TODO_ATTENTION_GUIDANCE);
    const help = registry.operationHelp(command);
    expect(help).toContain(PROJECT_TODO_DESCRIPTION_GUIDANCE);
    expect(help).toContain('"description":{');
    expect(help).toContain('"title":"Latest update"');
  }
});
it("exposes and enforces actionable title limits on every title mutation tool", async () => {
  const context = {
    signal: new AbortController().signal,
    toolCallId: "title-limit",
    runtime: {} as never,
  };
  for (const operation of registry
    .definitions()
    .filter((item) =>
      ["todos.create", "todos.update", "todos.update-many"].includes(item.command),
    )) {
    const help = registry.operationHelp(operation.command);
    expect(help).toContain('"maxLength":80');
    const input = (title: string) =>
      operation.command === "todos.create"
        ? { title, description: "Task details." }
        : operation.command === "todos.update"
          ? { id: "00000000-0000-4000-8000-000000000001", expectedRevision: 0, title }
          : {
              updates: [{ id: "00000000-0000-4000-8000-000000000001", expectedRevision: 0, title }],
            };
    expect(Schema.is(operation.inputSchema)(input("T".repeat(80)))).toBe(true);
    for (const length of [81, 513])
      await expect(operation.execute(input("T".repeat(length)), context)).rejects.toThrow(
        "at most 80 characters; use Latest update (description)",
      );
  }
});

it("returns the link that opens a to-do, but not on long reconciliation pages", async () => {
  const item = { ...fullProjectTodos().items[0]!, needsAttention: false };
  const page = { items: [item], total: 1, offset: 0, nextOffset: null };
  const todos = new CakeOperationRegistry(
    createProjectTodoOperations({
      select: unused,
      list: async () => page,
      read: async () => [{ id: item.id, todo: { ...item, sessions: [] } }],
      create: async () => item,
      update: async () => item,
      updateMany: async () => [item],
    }),
  );
  const context = {
    signal: new AbortController().signal,
    toolCallId: "links",
    runtime: {} as never,
  };
  const run = (command: string, input: object) =>
    todos
      .definitions()
      .find((operation) => operation.command === command)!
      .execute(input, context);
  const deepLink = `cake://todo/${item.id}`;
  const edit = { id: item.id, expectedRevision: 0 };
  expect(await run("todos.create", { title: "New", description: "" })).toMatchObject({ deepLink });
  expect(await run("todos.read", { id: item.id })).toMatchObject({ deepLink });
  expect(await run("todos.update", edit)).toMatchObject({ deepLink });
  expect(await run("todos.list", {})).toMatchObject({ items: [{ deepLink }] });
  expect(JSON.stringify(await run("todos.list", { view: "reconciliation" }))).not.toContain(
    deepLink,
  );
  expect(JSON.stringify(await run("todos.update-many", { updates: [edit] }))).not.toContain(
    deepLink,
  );
});
