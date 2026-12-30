import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import type { ProjectTodo } from "../../src/contracts/projects/project-todos";
import { composer, openSession, saveOldSession, shows } from "./harness/memory";
import { openProjectChat, showTodos } from "./harness/navigation";
import { type CakeData, type RunningCake, startCake } from "./harness/start-cake";

const id = (index: number) => `00000000-0000-4000-8000-0000000000${index}`;
const shortId = (index: number) => id(index).slice(-8);
const todo = (index: number, title: string, fields: Partial<ProjectTodo> = {}): ProjectTodo => ({
  id: id(index),
  title,
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
  createdAt: `2026-11-0${index % 10}T12:00:00.000Z`,
  ...fields,
});
const withTodos =
  (items: () => ProjectTodo[], more: object = {}): NonNullable<CakeData["state"]> =>
  ({ projects }) => ({
    ...more,
    projects: projects.map((project) => ({
      ...project,
      todos: { sequence: 0, selectedId: null, deliveryToken: null, pending: [], items: items() },
    })),
  });
const utilityModel = { provider: "fixture", modelId: "fixture-model", thinkingLevel: "off" };

const pill = () => within(screen.getByRole("group", { name: "Next to-do" }));
const recommends = (title: string) =>
  waitFor(() => pill().getByRole("button", { name: `Suggested: ${title}` }));
/** Clicks once the line takes clicks: shortly after a to-do appears it ignores them. */
const press = async ({ user }: RunningCake, name: string) =>
  user.click(
    await waitFor(() => {
      const button = pill().getByRole("button", { name });
      expect(button.ariaDisabled).not.toBe("true");
      return button;
    }),
  );
const text = (value: unknown) => JSON.stringify(value);

it("leads the user through every open to-do, also after a restart, without the agent's help", async () => {
  const cake = await startCake({
    state: withTodos(() => [todo(11, "Icons"), todo(12, "Search"), todo(13, "Build")]),
  });
  await openProjectChat(cake);
  await recommends("Icons");
  await press(cake, "Skip");
  await recommends("Search");

  // Opening it starts a discussion in the chat. The next one shows meanwhile.
  await press(cake, "Suggested: Search");
  const turn = await cake.model.nextTurn();
  const message = text(turn.messages.at(-1));
  expect(message).toContain("The user opened this suggested to-do to discuss it.");
  expect(message).toContain("ask whether to start it or keep the to-do for later");
  await recommends("Build");
  turn.say("Search works. I suggest closing it.").end();
  await shows("Search works. I suggest closing it.");
  await press(cake, "Skip");
  await recommends("Icons");

  await cake.restart();
  await openProjectChat(cake);
  await recommends("Icons");
  // Its second skip, the first one was before the restart. The others come before the question.
  for (const title of ["Icons", "Search", "Build"]) {
    await recommends(title);
    await press(cake, "Skip");
  }
  await waitFor(() => pill().getByText(/^Close it\?/));
  expect(pill().getByText("Icons")).toBeTruthy();
  await press(cake, "Close");
  await recommends("Search");
  await waitFor(async () => {
    const { todos } = (await cake.savedState()).projects[0]!;
    const open = todos?.items.filter(({ state }) => state === "open");
    expect(open?.map(({ title }) => title)).toEqual(["Search", "Build"]);
  });

  // Closed in the list: replaced at once, until nothing is left.
  const todos = await showTodos(cake);
  await cake.user.click(todos.getByRole("button", { name: "Mark done: Search" }));
  await waitFor(() => pill().getByText("Build"));
  await cake.user.click(todos.getByRole("button", { name: "Mark done: Build" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Next to-do" })).toBeNull());
});

it("shows the user and the agent no recommendation while a to-do needs attention", async () => {
  const cake = await startCake({
    state: withTodos(() => [
      todo(11, "Icons"),
      todo(12, "Decide", { needsAttention: true, attentionReason: "Choose a color" }),
    ]),
  });
  await openProjectChat(cake);
  await screen.findByRole("button", { name: "Open attention: Decide" });
  expect(pill().getByText("Needs you")).toBeTruthy();
  expect(pill().queryByText("Suggested")).toBeNull();
  const ask = async (message: string) => {
    await cake.user.type(await composer("Message Project Chat"), `${message}{Enter}`);
    const turn = await cake.model.nextTurn();
    turn.say(`Answer to ${message}`).end();
    await shows(`Answer to ${message}`);
    return text(turn.messages.at(-1));
  };
  const hidden = await ask("Hello");
  expect(hidden).toContain("<cake-subject>");
  expect(hidden).not.toContain("The composer recommends");

  await press(cake, "Clear attention: Decide");
  await recommends("Icons");
  expect(await ask("And now")).toContain(`The composer recommends to-do ${shortId(11)}`);
});

it("passes over a to-do while its session is at work", async () => {
  const associations: ProjectTodo["associations"][number][] = [];
  const cake = await startCake({
    files: async (folders) => {
      const session = saveOldSession(folders, "Repair sync", ["Repair it", "Started."]);
      associations.push({
        kind: "session",
        sessionId: session.getSessionId(),
        title: "Repair sync",
      });
    },
    state: withTodos(() => [todo(11, "Sync", { associations }), todo(12, "Search")]),
  });
  await openProjectChat(cake);
  await recommends("Sync");
  await openSession(cake, "Repair sync", "Started.");
  await cake.user.type(await composer("Message"), "Go on{Enter}");
  const turn = await cake.model.nextTurn();
  await openProjectChat(cake);
  await recommends("Search");
  turn.say("Repaired.").end();
  await recommends("Sync");
});

it("follows the order the chat's agent sets, drops reasons that no longer hold, and never ranks by itself", async () => {
  const cake = await startCake({
    state: withTodos(() => [todo(11, "Icons"), todo(12, "Search"), todo(13, "Build")], {
      utilityModel,
    }),
  });
  await openProjectChat(cake);
  await recommends("Icons");
  /** The agent makes one call in a turn that the user started, and reads what comes back. */
  const agentCalls = async (reply: string, command: string, input: object) => {
    await cake.user.type(await composer("Message Project Chat"), "What is next?{Enter}");
    (await cake.model.nextTurn()).call("cake", { command, input }).end();
    const turn = await cake.model.nextTurn();
    turn.say(reply).end();
    await shows(reply);
    return text(turn.messages.at(-1));
  };
  const waits = { reason: "The design waits for your yes.", nextStep: "Say whether to build it." };
  const result = await agentCalls("Search is next.", "todos.recommend", {
    items: [
      { id: shortId(12), reason: "You called it urgent.", nextStep: "Try the new search." },
      { id: shortId(13), ...waits },
    ],
  });
  expect(result).toContain(shortId(13));
  expect(result).toContain(waits.reason);
  expect(result).toContain("Icons");
  await recommends("Search");
  expect(pill().getByText("You called it urgent. Try the new search.")).toBeTruthy();

  const item = await (await showTodos(cake)).findByRole("button", { name: "Search" });
  await cake.user.pointer({ keys: "[MouseRight]", target: item });
  await cake.user.click(await screen.findByRole("menuitem", { name: /^delete/i }));
  const dialog = within(await screen.findByRole("alertdialog"));
  await cake.user.click(dialog.getByRole("button", { name: /^delete/i }));
  await recommends("Build");
  expect(pill().getByText(`${waits.reason} ${waits.nextStep}`)).toBeTruthy();

  await cake.restart();
  await openProjectChat(cake);
  await recommends("Build");
  expect(pill().getByText(`${waits.reason} ${waits.nextStep}`)).toBeTruthy();

  // The user said yes, so it no longer waits. It stays first, with a fact instead of the reason.
  await agentCalls("Build is approved.", "todos.update", {
    id: shortId(13),
    expectedRevision: 0,
    description: "Approved.",
  });
  await waitFor(() => expect(pill().getByText(/^Open since Nov 3, 2026\./)).toBeTruthy());
  await recommends("Build");
  // Two for each of the user's messages. Nothing asked a model for an order.
  expect(cake.model.assistantRequests).toHaveLength(4);
});
