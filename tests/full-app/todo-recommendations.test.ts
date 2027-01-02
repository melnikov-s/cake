import { screen, waitFor, within } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import type { ProjectTodo } from "../../src/contracts/projects/project-todos";
import {
  composer,
  launch,
  inProjectChat,
  openSession,
  received,
  run,
  saveOldSession,
  shows,
} from "./harness/memory";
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
/** The user brings up something else, which the agent files under a new topic. */
const changeSubject = async (cake: RunningCake, message: string) => {
  await cake.user.type(await composer("Message Project Chat"), `${message}{Enter}`);
  const turn = await run(cake, await cake.model.nextTurn(), "memory.set-subject", {
    newTopic: message,
  });
  turn.say(`Answer to ${message}`).end();
  await shows(`Answer to ${message}`);
};

it("resumes an interrupted topic without a to-do, also after a skip, queue removal and restart", async () => {
  const cake = await startCake({ state: withTodos(() => [todo(11, "Old backlog")]) });
  await openProjectChat(cake);
  const title = "Talk & Draw for Excalidraw";
  const start = async (message: string) => {
    await cake.user.type(await composer("Message Project Chat"), message + "{Enter}");
    return cake.model.nextTurn();
  };
  const proposal = await run(
    cake,
    await start("Add temporary annotations with targeted crops"),
    "memory.set-subject",
    { newTopic: title },
  );
  const subjectId = /topic-[a-z0-9]+/.exec(received(proposal))?.[0];
  expect(subjectId, received(proposal)).toBeTruthy();
  proposal.say("The annotations disappear after each explanation.").end();
  await shows("The annotations disappear after each explanation.");
  await inProjectChat(
    cake,
    "Include pause too",
    "Pause keeps the drawing visible. Ready to build?",
  );
  const change = await start("How does voice isolation work?");
  expect(text(change.messages.at(-1))).toContain(subjectId);
  const voice = await run(cake, change, "memory.set-subject", { newTopic: "Voice isolation" });
  const resume = {
    subjectId,
    reason: "Temporary annotations, pause and targeted crops agreed.",
    nextStep: "Ready to build?",
  };
  const suggested = await run(cake, voice, "todos.recommend", { resume });
  expect(received(suggested)).toContain('"from":"discussion"');
  const name = "Resume discussion: " + title;
  const visible = () => waitFor(() => pill().getByRole("button", { name }));
  await visible();
  expect(pill().getByText(resume.reason + " " + resume.nextStep)).toBeTruthy();
  await press(cake, name);
  await recommends("Old backlog");
  await cake.user.click(
    await screen.findByRole("button", { name: "Cancel queued message: " + name }),
  );
  await visible();
  await press(cake, "Skip");
  await recommends("Old backlog");
  const rerank = await run(cake, suggested, "todos.recommend", { resume });
  expect(JSON.parse(received(rerank))).toMatchObject({
    order: [{ title: "Old backlog" }, { title }],
    skippedByUser: [{ title }],
  });
  rerank.say("Voice isolation filters background noise.").end();
  await shows("Voice isolation filters background noise.");
  await cake.restart();
  await openProjectChat(cake);
  await recommends("Old backlog");
  await press(cake, "Skip");
  await visible();
  await press(cake, name);
  const discussion = await cake.model.nextTurn();
  expect(received(discussion)).toContain("Briefly recap");
  expect(received(discussion)).toContain(subjectId);
  const read = await run(cake, discussion, "memory.read", { subjectId });
  expect(received(read)).toContain("Include pause too");
  expect(received(read)).toContain("targeted crops");
  const refused = await run(cake, read, "todos.create", { title: "Build it", description: "" });
  expect(received(refused)).toContain("Resuming a discussion starts no work");
  refused.say("We agreed on crops and pause. I recommend building it. Shall I?").end();
  await shows("We agreed on crops and pause. I recommend building it. Shall I?");
  expect(screen.getByText(/You resumed the discussion/)).toBeTruthy();
  await recommends("Old backlog");
  const answer = await start("Not yet");
  expect(received(answer)).toContain("Current subject: topic " + subjectId);
  expect(received(answer)).not.toContain("recommends resuming");
  answer.say("I’ll wait.").end();
  await shows("I’ll wait.");
  const project = (await cake.savedState()).projects[0]!;
  expect(project.todos?.items.map((item) => item.title)).toEqual(["Old backlog"]);
  expect(project.todoRecommendations?.discussions).toBeUndefined();
});

it("offers an interrupted to-do once, withdraws it on return and rejects the current discussion", async () => {
  const cake = await startCake({
    state: withTodos(() => [todo(11, "Old backlog"), todo(12, "Release design")]),
  });
  await openProjectChat(cake);
  const file = async (message: string, target: object) => {
    await cake.user.type(await composer("Message Project Chat"), message + "{Enter}");
    return run(cake, await cake.model.nextTurn(), "memory.set-subject", target);
  };
  const design = { todoId: shortId(12) };
  const first = await file("Can we release on Monday?", design);
  first.say("Monday works. Who signs off?").end();
  await shows("Monday works. Who signs off?");
  const todos = await showTodos(cake);
  await cake.user.click(
    todos.getByRole("button", { name: "Attach to-do as context: Old backlog" }),
  );
  await cake.user.type(await composer("Message Project Chat"), "Tell me about the backlog{Enter}");
  const next = await cake.model.nextTurn();
  expect(received(next)).toContain("Current subject: to-do " + shortId(11));
  expect(received(next)).toContain("switched from " + shortId(12));
  const resume = { subjectId: shortId(12), reason: "Monday works.", nextStep: "Who signs off?" };
  const result = await run(cake, next, "todos.recommend", { resume });
  expect(JSON.parse(received(result))).toMatchObject({
    order: [{ title: "Release design", from: "discussion" }, { title: "Old backlog" }],
  });
  result.say("There is one other task.").end();
  await shows("There is one other task.");
  await screen.findByRole("button", { name: "Resume discussion: Release design" });
  const back = await file("I’ll sign off on Monday", design);
  await recommends("Old backlog");
  const current = await run(cake, back, "todos.recommend", { resume });
  expect(received(current)).toContain("Choose a different subject");
  current.say("Monday is confirmed.").end();
  await shows("Monday is confirmed.");
  expect(pill().getByRole("button", { name: "Skip" }).ariaDisabled).toBe("true");
});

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
  // The chat is still about Search, so that one is passed over.
  await press(cake, "Skip");
  await recommends("Build");
  await changeSubject(cake, "Lunch");
  // The skip just now was the second for Icons, the first one was before the restart. The others
  // come before the question.
  for (const title of ["Search", "Build"]) {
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

  // Once the chat is about it, both get the next one instead.
  await cake.user.type(await composer("Message Project Chat"), "About the icons{Enter}");
  const moved = await run(cake, await cake.model.nextTurn(), "memory.set-subject", {
    todoId: shortId(11),
  });
  moved.say("Which size?").end();
  await shows("Which size?");
  await recommends("Decide");
  const current = await ask("Small");
  expect(current).toContain(`Current subject: to-do ${shortId(11)}`);
  expect(current).toContain(`The composer recommends to-do ${shortId(12)}`);
});

it.each(["todos.promote-topic", "todos.create"])(
  "lists work from %s immediately without suggesting it on the way to a session",
  async (command) => {
    const existing = command === "todos.promote-topic";
    const cake = await startCake({
      state: ({ projects }) => ({
        projects: projects.map((project) => ({
          ...project,
          todos: {
            sequence: 0,
            selectedId: null,
            deliveryToken: null,
            pending: [],
            items: existing ? [todo(11, "Icons")] : [],
          },
          // A new item would normally come before one already put off.
          todoRecommendations: { ranked: [], later: existing ? [id(11)] : [], skips: {} },
        })),
      }),
    });
    await openProjectChat(cake);
    if (existing) await recommends("Icons");
    const list = await showTodos(cake);
    const unchanged = () => {
      if (!existing) expect(screen.queryByRole("group", { name: "Next to-do" })).toBeNull();
      else {
        expect(pill().getByRole("button", { name: "Suggested: Icons" })).toBeTruthy();
        expect(pill().getByRole("button", { name: "Skip" }).dataset.tooltip).toBe(
          "There is no other to-do to suggest",
        );
      }
    };
    await cake.user.type(await composer("Message Project Chat"), "Fix the sync issue{Enter}");
    const start = await cake.model.nextTurn();
    // Check every render across the link and launch, not just the tool results.
    const seen = new Set<string | null>();
    const observer = new MutationObserver(() => {
      seen.add(
        document.querySelector('[aria-label^="Suggested: "]')?.getAttribute("aria-label") ?? null,
      );
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-label"],
    });
    onTestFinished(() => observer.disconnect());
    const created = await run(cake, start, command, {
      title: "Repair sync",
      ...(existing ? {} : { description: "" }),
    });
    const todoId = /"(?:todoId|id)":"([0-9a-f]{8})"/.exec(received(created))?.[1];
    expect(todoId, received(created)).toBeTruthy();
    await list.findByRole("button", { name: "Repair sync" });
    unchanged();
    const order = await run(cake, created, "todos.recommend", {});
    expect(JSON.parse(received(order))).toMatchObject({
      shown: existing ? expect.stringMatching(new RegExp(`${shortId(11)}$`)) : null,
    });
    const prompt = "Check the sync path.";
    const { parent, worker } = await launch(
      cake,
      order,
      "sessions.create",
      {
        workspacePath: cake.folders.project(),
        title: "Sync session",
        prompt,
        todoId,
        resultDelivery: "ignore",
      },
      prompt,
    );
    unchanged();
    parent.say("Investigation started.").end();
    await shows("Investigation started.");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
    unchanged();
    observer.disconnect();
    expect([...seen]).toEqual([existing ? "Suggested: Icons" : null]);
    worker.say("Sync repaired.").end();
    // The chat has been about the new to-do since it was made.
    await changeSubject(cake, "Lunch");
    await recommends("Repair sync");
  },
);

it("recommends new work once the chat is about something else", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await cake.user.type(await composer("Message Project Chat"), "Track the release{Enter}");
  const turn = await run(cake, await cake.model.nextTurn(), "todos.create", {
    title: "Release notes",
    description: "",
    needsAttention: true,
    attentionReason: "Confirm the release date",
  });
  // Attention still takes priority even within the creating turn.
  await screen.findByRole("button", { name: "Open attention: Release notes" });
  await press(cake, "Clear attention: Release notes");
  await waitFor(() => expect(screen.queryByRole("group", { name: "Next to-do" })).toBeNull());
  turn.say("Added release notes.").end();
  await shows("Added release notes.");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
  expect(screen.queryByRole("group", { name: "Next to-do" })).toBeNull();
  await changeSubject(cake, "Lunch");
  await recommends("Release notes");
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
