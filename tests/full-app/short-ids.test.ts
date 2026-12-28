import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import type { FixtureTurn } from "../electron/fixtures/fixture-model";
import { openProjectChat } from "./harness/navigation";
import { startCake, type RunningCake } from "./harness/start-cake";

const text = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => part.text ?? "").join("\n")
      : "";

/** Turns of several agents, each found by what it was first asked. */
function agentTurns({ model }: RunningCake) {
  const waiting: FixtureTurn[] = [];
  const asked = (turn: FixtureTurn) =>
    text(turn.messages.find((message) => message.role === "user")?.content);
  return async (request: string) => {
    for (;;) {
      const index = waiting.findIndex((turn) => asked(turn).includes(request));
      if (index >= 0) return waiting.splice(index, 1)[0]!;
      waiting.push(await model.nextTurn());
    }
  };
}

const pane = () => within(document.querySelector<HTMLElement>('[data-slot="session-pane"]')!);

/** The agent that answers `request`. Each command it runs gives the text that it reads. */
async function agentOn(turnOf: ReturnType<typeof agentTurns>, request: string) {
  let turn = await turnOf(request);
  return {
    async run(command: string, input: object) {
      turn.call("cake", { command, input }).end();
      turn = await turnOf(request);
      return text(turn.messages.findLast((message) => message.role === "tool")?.content);
    },
    say: (reply: string) => turn.say(reply).end(),
  };
}

async function projectChatAgent(cake: RunningCake, request: string) {
  const turnOf = agentTurns(cake);
  await openProjectChat(cake);
  await cake.user.type(
    await pane().findByRole("combobox", { name: "Message Project Chat" }),
    `${request}{Enter}`,
  );
  return { turnOf, ...(await agentOn(turnOf, request)) };
}

/** An ID as the result shows it, which must be the short form. */
function shortIn(result: string, name: string) {
  const value = new RegExp(`"${name}":"([^"]+)"`).exec(result)?.[1];
  expect(value, result).toMatch(/^[0-9a-f]{8}$/);
  return value!;
}

const endsWith = (short: string) => expect.stringMatching(new RegExp(`^.{28}${short}$`));

it("lets an agent work with the short IDs it reads, and opens short and full links", async () => {
  const cake = await startCake();
  const { user } = cake;
  const { turnOf, run, say } = await projectChatAgent(cake, "Organize the release");
  const savedTodo = async () => {
    const [todo] = (await cake.savedState()).projects[0]!.todos!.items;
    return todo!;
  };

  const todoId = shortIn(
    await run("todos.create", { title: "Write the notes", description: "For users" }),
    "id",
  );
  await run("todos.update", { id: todoId, expectedRevision: 0, description: "For the team" });
  expect(await savedTodo()).toMatchObject({
    id: endsWith(todoId),
    description: "For the team",
  });

  const sessionId = shortIn(
    await run("sessions.create", {
      title: "Release notes",
      prompt: "Draft the notes",
      workspacePath: cake.folders.project(),
      todoId,
    }),
    "sessionId",
  );
  (await turnOf("Draft the notes")).say("Drafted.").end();
  await run("sessions.send", { sessionId, text: "Add the date", resultDelivery: "ignore" });
  const continued = await turnOf("Draft the notes");
  expect(text(continued.messages.at(-1)?.content)).toContain("Add the date");
  continued.say("Added the date.").end();
  // The to-do keeps the full ID of the session.
  const association = (await savedTodo()).associations.find((item) => item.kind === "session");
  expect(association?.sessionId).toEqual(endsWith(sessionId));

  const handleId = shortIn(await run("subagents.start", { task: "Check the dates" }), "handleId");
  (await turnOf("Check the dates")).say("The dates are right.").end();
  await run("subagents.wait", { handleId });
  await run("subagents.follow-up", { handleId, prompt: "Check the names too" });
  const followUp = await turnOf("Check the dates");
  expect(text(followUp.messages.at(-1)?.content)).toContain("Check the names too");
  followUp.say("The names are right.").end();

  say(
    `See [short](cake://session/${sessionId}) and [full](cake://session/${association!.sessionId}).`,
  );
  for (const name of ["short", "full"]) {
    await openProjectChat(cake);
    await user.click(await pane().findByRole("link", { name: new RegExp(`${name}$`) }));
    await pane().findByText("Added the date.");
  }
});

it("finds every kind of item by its short ID, and changes nothing if it could mean two", async () => {
  const twins = [
    "5c9e3267-19ed-4e44-8a9b-3c44dd8f790c",
    "6d0f4378-2afe-4f55-9bac-4d55dd8f790c",
  ] as const;
  const third = "7e105489-3b0f-4a66-8cbd-5e6600112233";
  const cake = await startCake({
    state: ({ projects }) => ({
      projects: projects.map((project) => ({
        ...project,
        todos: {
          sequence: 0,
          selectedId: null,
          deliveryToken: null,
          pending: [],
          items: [...twins, third].map((id) => ({
            id,
            title: id,
            description: "",
            status: "",
            state: "open" as const,
            revision: 0,
            associations: [],
          })),
        },
      })),
    }),
  });
  const { turnOf, run, say } = await projectChatAgent(cake, "Clean up");
  const project = cake.folders.project();
  const savedTodos = async () => (await cake.savedState()).projects[0]!.todos!.items;
  /** Both forms of an ID must give the same answer. */
  const same = async (command: string, short: object, full: object) => {
    const result = await run(command, short);
    expect(await run(command, full)).toBe(result);
    return result;
  };

  // Two to-dos end the same way.
  const before = await savedTodos();
  const change = { expectedRevision: 0, description: "Changed" };
  const refused = await run("todos.update", { id: "dd8f790c", ...change });
  for (const id of twins) expect(refused).toContain(id);
  expect(await savedTodos()).toEqual(before);
  await run("todos.update", { id: twins[0], ...change });
  expect((await savedTodos()).map((todo) => todo.description).toSorted()).toEqual([
    "",
    "",
    "Changed",
  ]);

  // A done to-do leaves the open list for the archive.
  await run("todos.update", { id: "00112233", expectedRevision: 0, state: "done" });
  expect(await same("todos.read", { id: "00112233" }, { id: third })).toContain('"state":"done"');
  // Of several, a short ID that could mean two fails alone.
  const several = (await run("todos.read", { ids: ["dd8f790c", "00112233", twins[1]] })).split(
    "\n",
  );
  expect(several.map((line) => line.split("\t")[0])).toEqual([
    "3 IDs",
    "id",
    "00112233",
    "dd8f790c",
    "Not read:",
    "id",
    "dd8f790c",
  ]);
  expect(several.at(-1)).toContain("Ambiguous to-do reference");

  const created = await run("sessions.create", {
    title: "Alpha",
    prompt: "Alpha work",
    workspacePath: project,
    newTodo: true,
  });
  const alpha = shortIn(created, "sessionId");
  (await turnOf("Alpha work")).say("Alpha is done.").end();
  const alphaId = (await savedTodos())
    .flatMap((todo) => todo.associations)
    .flatMap((item) => (item.kind === "session" ? [item.sessionId] : []))[0]!;
  expect(alphaId).toEqual(endsWith(alpha));
  await waitFor(async () =>
    expect(await run("sessions.read", { sessionId: alpha })).toContain("Alpha is done."),
  );

  // A link to one message, as a result gives it and as older ones did.
  const listed = await run("messages.list", { sessionId: alpha });
  const query = new RegExp(`cake://session/${alpha}(\\?message=\\S+)`).exec(listed)?.[1];
  expect(query, listed).toBeTruthy();
  await same(
    "messages.read",
    { ref: `cake://session/${alpha}${query}` },
    { ref: `cake://session/${alphaId}${query}` },
  );

  // Another agent has no more rights with a short ID than with the full one.
  await run("sessions.create", {
    title: "Beta",
    prompt: "Beta work",
    workspacePath: project,
    newTodo: true,
  });
  const beta = await agentOn(turnOf, "Beta work");
  const denied = await beta.run("worktrees.discard", { sessionId: alpha });
  expect(denied).toContain("Only a Session Family parent");
  expect(await beta.run("worktrees.discard", { sessionId: alphaId })).toBe(denied);
  beta.say("Beta is done.");

  // A resolved session.
  await run("sessions.resolve", {
    targets: [{ kind: "project", sessionId: alpha }],
    resolved: true,
  });
  expect(await same("sessions.info", { sessionId: alpha }, { sessionId: alphaId })).toContain(
    '"lifecycle":"resolved"',
  );

  // A released subagent is still found, so the answer is about its state and not its ID.
  const handleId = shortIn(await run("subagents.start", { task: "Check the dates" }), "handleId");
  (await turnOf("Check the dates")).say("The dates are right.").end();
  await run("subagents.close", { handleId });
  expect(await run("subagents.follow-up", { handleId, prompt: "And names" })).not.toContain(
    "Unknown subagent reference",
  );
  expect(await run("subagents.follow-up", { handleId: "ffffffff", prompt: "x" })).toContain(
    "Unknown subagent reference: ffffffff",
  );

  // One wrong ID in a batch stops all of it.
  const batch = { text: "Go on", resultDelivery: "ignore" };
  expect(await run("sessions.send-batch", { sessionIds: [alpha, "ffffffff"], ...batch })).toBe(
    "Unknown session reference: ffffffff",
  );

  // A second session with the same last characters, in the files that Pi keeps.
  const twin = `${alphaId.startsWith("0") ? "1" : "0"}${alphaId.slice(1)}`;
  const files = (await readdir(cake.folders.home, { recursive: true })).filter(
    (path) => path.endsWith(".jsonl") && path.includes(alphaId),
  );
  const file = join(cake.folders.home, files[0]!);
  await writeFile(
    file.replace(alphaId, twin),
    (await readFile(file, "utf8")).replaceAll(alphaId, twin),
  );
  const ambiguous = await run("sessions.send", { sessionId: alpha, text: "Go on" });
  expect(ambiguous).toContain("Ambiguous session reference");
  expect(ambiguous).toContain(alphaId);
  expect(ambiguous).toContain(twin);
  say(`[Which one](cake://session/${alpha})`);
  await cake.user.click(await pane().findByRole("link", { name: /Which one$/ }));
  await screen.findByText(/Ambiguous session reference/);
});
