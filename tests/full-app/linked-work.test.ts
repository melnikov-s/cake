import { waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import type { ProjectTodo } from "../../src/contracts/projects/project-todos";
import {
  askProjectChat,
  composer,
  finish,
  launch,
  openSession,
  received,
  run,
  saveOldSession,
  shows,
} from "./harness/memory";
import { type RunningCake, startCake } from "./harness/start-cake";

const id = (index: number) => `00000000-0000-4000-8000-0000000000${index}`;
const shortId = (index: number) => id(index).slice(-8);
const design = "Pi Durable";
const oldText = "The design is finished. Approve the test size in its session.";
const written = "2026-01-05T12:30:00.000Z";

/** A session that designed something, linked to these to-dos, each in the list of the project. */
async function startWithDesign(...items: Partial<ProjectTodo>[]) {
  let sessionId = "";
  const cake = await startCake({
    files: async (folders) => {
      sessionId = saveOldSession(folders, design, ["Design it", "Designed."]).getSessionId();
    },
    state: ({ projects }) => ({
      projects: projects.map((project) => ({
        ...project,
        todos: {
          sequence: 0,
          selectedId: null,
          deliveryToken: null,
          pending: [],
          items: items.map((fields, index) => ({
            id: id(11 + index),
            title: `${design} ${index + 1}`,
            description: oldText,
            status: "",
            state: "open" as const,
            revision: 0,
            createdAt: written,
            modifiedAt: written,
            associations: [{ kind: "session" as const, sessionId, title: design }],
            ...fields,
          })),
        },
      })),
    }),
  });
  return { cake, sessionId };
}

const savedTodos = async (cake: RunningCake) =>
  (await cake.savedState()).projects[0]?.todos?.items ?? [];
const sessionsOf = (todo: ProjectTodo | undefined) =>
  todo?.associations.flatMap((link) => (link.kind === "session" ? [link.sessionId] : []));

/** The user tells the agent of the design session to go on, and it is their turn. */
async function goOn(cake: RunningCake) {
  await openSession(cake, design, "Designed.");
  await cake.user.type(await composer("Message"), "Build it in its own session{Enter}");
  return cake.model.nextTurn();
}
const build = { name: "Build it", initialPrompt: "Remove the packages." };

it("keeps a to-do open for work that its session starts, and shows the Project Chat's agent that its text is old", async () => {
  const { cake, sessionId } = await startWithDesign({});
  const { parent, worker } = await launch(
    cake,
    await goOn(cake),
    "session.create",
    build,
    build.initialPrompt,
  );
  expect(received(parent)).toContain(shortId(11));
  parent.say("The build has started.").end();
  await shows("The build has started.");
  // One to-do for both sessions, not another one for the build.
  const [todo, ...others] = await savedTodos(cake);
  expect(others).toEqual([]);
  expect(todo).toMatchObject({ id: id(11), state: "open", description: oldText });
  const linked = sessionsOf(todo)!;
  expect(linked).toEqual([sessionId, expect.any(String)]);
  const buildId = linked[1]!;

  // The design session ends first. The to-do waits for the build.
  let chat = await askProjectChat(cake);
  chat = await run(cake, chat, "sessions.resolve", {
    targets: [{ kind: "project", sessionId }],
    resolved: true,
  });
  expect((await savedTodos(cake)).map(({ state }) => state)).toEqual(["open"]);
  worker.say("Removed the packages.").end();
  // The link and the resolution changed the to-do or its work, but nobody wrote its text again.
  await waitFor(async () => {
    chat = await run(cake, chat, "todos.recommend", {});
    expect(JSON.parse(received(chat)).order).toMatchObject([
      {
        id: shortId(11),
        updatedAt: written,
        mayBeOld: [
          { sessionId: sessionId.slice(-8), resolved: true },
          { sessionId: buildId.slice(-8), resolved: false },
        ],
      },
    ]);
  });
  chat = await run(cake, chat, "sessions.resolve", {
    targets: [{ kind: "project", sessionId: buildId }],
    resolved: true,
  });
  await waitFor(async () => {
    chat = await run(cake, chat, "todos.read", { id: shortId(11) });
    expect(received(chat)).toContain('"state":"done"');
  });
  await finish(chat);
});

it("gives unrelated work a to-do of its own if the agent says so", async () => {
  const { cake, sessionId } = await startWithDesign({});
  const { parent, worker } = await launch(
    cake,
    await goOn(cake),
    "session.create",
    { ...build, newTodo: true },
    build.initialPrompt,
  );
  parent.say("Started.").end();
  worker.say("Done.").end();
  await waitFor(async () => {
    const [todo, own] = await savedTodos(cake);
    expect(sessionsOf(todo)).toEqual([sessionId]);
    expect(own?.title).toBe(build.name);
    expect(sessionsOf(own)).not.toContain(sessionId);
  });
});

it("asks which to-do is meant if the session works for several", async () => {
  // Cake saved such links before a session could have only one to-do.
  const { cake } = await startWithDesign({}, {});
  const before = await savedTodos(cake);
  const refused = await run(cake, await goOn(cake), "session.create", build);
  for (const text of ["Nothing was started", shortId(11), shortId(12), "newTodo: true"])
    expect(received(refused)).toContain(text);
  expect(await savedTodos(cake)).toEqual(before);
  const { parent, worker } = await launch(
    cake,
    refused,
    "session.create",
    { ...build, todoId: shortId(12) },
    build.initialPrompt,
  );
  parent.say("Started.").end();
  worker.say("Done.").end();
  await waitFor(async () => {
    const [first, second, ...others] = await savedTodos(cake);
    expect([first, second].map((todo) => sessionsOf(todo)?.length)).toEqual([1, 2]);
    expect(others).toEqual([]);
  });
});
