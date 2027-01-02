import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { type ProjectTodo } from "../../src/contracts/projects/project-todos";
import { openProjectChat, showTodos } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

const first = "Startup investigation";
const second = "Improve project navigation";
const todo = (id: string, title: string): ProjectTodo => ({
  id: `00000000-0000-4000-8000-0000000000${id}`,
  title,
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
});

it("shows only the focused to-do's messages, live, while switching and after a restart", async () => {
  const cake = await startCake({
    state: ({ projects }) => ({
      projects: projects.map((project) => ({
        ...project,
        todos: {
          sequence: 0,
          selectedId: null,
          deliveryToken: null,
          pending: [],
          items: [todo("11", first), todo("12", second)],
        },
      })),
    }),
  });
  const { user, model } = cake;
  const chat = () => within(document.querySelector<HTMLElement>('[data-slot="session-pane"]')!);
  const transcript = () => within(document.querySelector<HTMLElement>(".transcript")!);
  const working = () => transcript().queryByRole("status", { name: "Churning in progress" });
  const workLogs = () => [
    ...document.querySelectorAll<HTMLDetailsElement>('.transcript [data-slot="activity-group"]'),
  ];
  const focus = async (title: string) => {
    const todos = await showTodos(cake);
    const row = () => todos.getByRole("button", { name: title });
    if (row().getAttribute("aria-pressed") !== "true") await user.click(row());
    await waitFor(() => expect(row().getAttribute("aria-pressed")).toBe("true"));
  };
  const send = (text: string) =>
    user.type(chat().getByRole("combobox", { name: "Message Project Chat" }), `${text}{Enter}`);
  const idle = () =>
    waitFor(() => expect(chat().queryByRole("button", { name: "Stop" })).toBeNull());

  await openProjectChat(cake);
  await focus(first);
  // The composer comes with the chat's messages. After that it stays, whatever is focused.
  await chat().findByRole("combobox", { name: "Message Project Chat" });
  await send("Range alpha one");
  const turn = await model.nextTurn();
  await waitFor(() => expect(working()).not.toBeNull());
  turn.think("Visible work on the first A range.");
  await waitFor(() =>
    expect(workLogs()[0]?.querySelector("summary")?.textContent).toContain("Reasoning"),
  );

  await focus(second);
  await transcript().findByText("No messages yet for this to-do.");
  expect(transcript().queryByText("Range alpha one")).toBeNull();
  expect(working()).toBeNull();
  // The chat still works on the first to-do, so this waits its turn.
  await send("Range charlie");
  turn.call("cake", { command: "todos.read", input: { id: todo("11", first).id } }).end();
  const afterTool = await model.nextTurn();

  await focus(first);
  await waitFor(() => expect(workLogs().at(-1)?.textContent).toContain("1 tool call"));
  await user.click(workLogs().at(-1)!.querySelector("summary")!);
  await within(workLogs().at(-1)!).findByRole("button", { name: /todos\.read/ });
  afterTool.say("First A reply is streaming");
  await transcript().findByText("First A reply is streaming");
  afterTool.say(" and now complete.").end();
  await transcript().findByText("First A reply is streaming and now complete.");
  (await model.nextTurn()).say("Answer for charlie.").end();
  await focus(second);
  await transcript().findByText("Answer for charlie.");
  expect(transcript().queryByText("Range alpha one")).toBeNull();
  await idle();

  await send("Range bravo");
  (await model.nextTurn()).say("Answer for bravo.").end();
  await transcript().findByText("Answer for bravo.");
  await idle();
  await focus(first);
  await send("Range alpha two");
  (await model.nextTurn()).call("cake", { command: "projects.list", input: {} }).end();
  (await model.nextTurn()).say("Answer for alpha two.").end();
  await transcript().findByText("Answer for alpha two.");
  await idle();

  await cake.restart();
  await openProjectChat(cake);
  await focus(first);
  await transcript().findByText("Answer for alpha two.");
  await transcript().findByText("First A reply is streaming and now complete.");
  await waitFor(() => expect(transcript().queryByText("Answer for bravo.")).toBeNull());
  // Focus shows the saved dialogue. The work behind it is in the whole chat.
  await waitFor(() => expect(workLogs()).toHaveLength(0));
  await user.click(chat().getByRole("button", { name: "All messages" }));
  for (const text of ["Range alpha one", "Range charlie", "Range bravo", "Range alpha two"])
    expect(await transcript().findAllByText(text)).toHaveLength(1);
  await transcript().findByText("Answer for bravo.");
  await waitFor(() => expect(workLogs()).toHaveLength(2));
  for (const log of workLogs()) if (!log.open) await user.click(log.querySelector("summary")!);
  await transcript().findByRole("button", { name: /todos\.read/ });
  await transcript().findByRole("button", { name: /projects\.list/ });
});
