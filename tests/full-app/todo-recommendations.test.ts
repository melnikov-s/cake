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

const pill = () =>
  within(screen.getByRole("group", { name: /^(Recommendation$|Next to-do$|Close this to-do\?)/ }));
const recommends = (title: string) =>
  waitFor(() => pill().getByRole("button", { name: `Recommended next: ${title}` }));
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
  await press(cake, "Skip for now");
  await recommends("Search");

  // Opening it starts a discussion in the chat. The next one shows meanwhile.
  await press(cake, "Recommended next: Search");
  const turn = await cake.model.nextTurn();
  const message = text(turn.messages.at(-1));
  expect(message).toContain("The user opened Recommended next to discuss this to-do.");
  expect(message).toContain("ask whether to start it, keep the to-do for later or close it");
  await recommends("Build");
  turn.say("Search works. I suggest closing it.").end();
  await shows("Search works. I suggest closing it.");
  await press(cake, "Skip for now");
  await recommends("Icons");

  await cake.restart();
  await openProjectChat(cake);
  await recommends("Icons");
  // Its second skip, the first one was before the restart.
  await press(cake, "Skip for now");
  await waitFor(() => pill().getByText("Close this to-do?"));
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
  await recommends("Build");
  await cake.user.click(todos.getByRole("button", { name: "Mark done: Build" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Recommendation" })).toBeNull());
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
  expect(screen.queryByRole("group", { name: "Recommendation" })).toBeNull();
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

it("ranks in the background, without a turn in the chat or a wait for its answer", async () => {
  const cake = await startCake({
    state: withTodos(() => [todo(11, "Icons"), todo(12, "Search")], { utilityModel }),
  });
  await openProjectChat(cake);
  await recommends("Icons");
  const ranking = await cake.model.nextTurn();
  expect(text(ranking.messages[0])).toContain("You decide which open to-dos");

  // The chat answers while the ranking is still at work.
  await cake.user.type(await composer("Message Project Chat"), "Hello{Enter}");
  const answer = await cake.model.nextTurn();
  expect(text(answer.messages)).not.toContain("You decide which open to-dos");
  answer.say("Hello to you.").end();
  await shows("Hello to you.");
  await recommends("Icons");

  ranking
    .call("rank", {
      todos: [{ id: shortId(12), reason: "Users can't find files.", nextStep: "Test the fix." }],
    })
    .end();
  await recommends("Search");
  expect(pill().getByText("Users can't find files. Test the fix.")).toBeTruthy();

  await cake.user.type(await composer("Message Project Chat"), "And now?{Enter}");
  const next = await cake.model.nextTurn();
  // Its context has what the composer shows, and nothing of the ranking.
  expect(text(next.messages.at(-1))).toContain("Users can't find files.");
  expect(next.messages.filter(({ role }) => role === "user")).toHaveLength(2);
  next.say("Search is next.").end();
  await shows("Search is next.");
  await cake.restart();
  await openProjectChat(cake);
  await recommends("Search");
  expect(cake.model.assistantRequests).toHaveLength(3);
});
