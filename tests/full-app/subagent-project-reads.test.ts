import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import type { ApplicationState } from "../../src/contracts/application/application-data";
import type { ProjectTodo } from "../../src/contracts/projects/project-todos";
import { fixtureDefaultPreset } from "../electron/fixtures/fixture-model";
import { installFakeClaude } from "../helpers/fakeClaude";
import {
  composer,
  finish,
  inProjectChat,
  launch,
  match,
  onlyProgress,
  received,
  run,
  search,
  shows,
  topicOf,
} from "./harness/memory";
import { openCakeChat, openProjectChat } from "./harness/navigation";
import { type CakeData, type RunningCake, startCake } from "./harness/start-cake";

type Turn = Awaited<ReturnType<RunningCake["model"]["nextTurn"]>>;

const northTodo = "10000000-0000-4000-8000-0000000000a1";
const southTodo = "20000000-0000-4000-8000-0000000000b2";
const todo = (id: string, title: string, description: string): ProjectTodo => ({
  id,
  title,
  description,
  status: "",
  state: "open",
  revision: 0,
  associations: [],
});

/** Cake with a to-do in each of two projects. */
async function startWithTodos(
  data: Pick<CakeData, "files"> & { presets?: ApplicationState["modelPresets"] } = {},
) {
  // memory.query runs in a process of Cake's own executable, which has to be Electron's Node.
  const original = process.execPath;
  try {
    process.execPath = createRequire(import.meta.url)("electron") as string;
    return await startCake({
      projects: ["north", "south"],
      ...(data.files ? { files: data.files } : null),
      state: ({ projects }) => ({
        projects: projects.map((project) => ({
          ...project,
          todos: {
            sequence: 0,
            selectedId: null,
            deliveryToken: null,
            pending: [],
            items: [
              project.name === "north"
                ? todo(northTodo, "Repair the north gate", "Its hinge is loose.")
                : todo(southTodo, "Repair the south gate", "Its lock is stuck."),
            ],
          },
        })),
        ...(data.presets
          ? {
              modelPresets: [...fixtureDefaultPreset().modelPresets, ...data.presets],
            }
          : null),
      }),
    });
  } finally {
    process.execPath = original;
  }
}

const ask = async (cake: RunningCake, chat: string, text: string) => {
  await cake.user.type(await composer(chat), `${text}{Enter}`);
  return cake.model.nextTurn();
};

/** Has the chat whose turn it is start a subagent, and lets the chat finish. */
async function startWorker(cake: RunningCake, turn: Turn, input: object) {
  const task = "Look up the gate.";
  const { parent, worker } = await launch(
    cake,
    turn,
    "subagents.start",
    { task, continuation: "none", ...input },
    task,
  );
  const handleId = /"handleId":"([0-9a-f]{8})"/.exec(received(parent))?.[1];
  expect(handleId, received(parent)).toBeTruthy();
  parent.say("Subagent started.").end();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
  return { worker, handleId: handleId! };
}

const refused = /Unknown Cake command/;
const reads = [
  ["todos.list", {}],
  ["todos.read", { id: northTodo }],
  ["memory.search", { query: "marble" }],
  ["memory.query", { sql: "SELECT id, text FROM messages" }],
  ["memory.discussed", { on: "today" }],
  ["memory.read", { messageId: "m1" }],
] as const;

it("reads the to-dos and saved conversations of its own project, and nothing from elsewhere", async () => {
  const cake = await startWithTodos();
  await openProjectChat(cake, "south");
  await inProjectChat(cake, "Marble south only.", "South noted.");
  await openCakeChat(cake);
  (await ask(cake, "Message Cake Chat", "Marble global only.")).say("Global noted.").end();
  await shows("Global noted.");
  await openProjectChat(cake, "north");
  await inProjectChat(cake, "Marble north only.", "North noted.");
  (await ask(cake, "Message Project Chat", "/sidechat Marble in private.")).say("Aside.").end();
  const aside = await search(
    cake,
    await ask(cake, "Reply to side chat", "Look at the aside"),
    { query: "marble" },
    "Marble in private.",
  );
  const privateId = match(aside.found, "Marble in private.").messageId!;

  // Not even a subagent of the side chat itself can read the side chat.
  const besides = await startWorker(cake, aside.turn, {
    projectPath: cake.folders.project("north"),
  });
  const seen = await search(cake, besides.worker, { query: "marble" }, "Marble north only.");
  expect(seen.found).not.toContain("private");
  seen.turn.say("Looked.").end();
  await cake.user.click(await screen.findByRole("button", { name: "Close side chat" }));

  // The chat itself may read the other project and Cake Chat, and so knows their IDs.
  const south = await search(
    cake,
    await ask(cake, "Message Project Chat", "Compare the gates"),
    { query: "marble", project: "south" },
    "Marble south only.",
  );
  const global = await search(
    cake,
    south.turn,
    { query: "marble", project: "cake-chat" },
    "Marble global only.",
  );
  const southId = match(south.found, "Marble south only.").messageId!;
  const globalId = match(global.found, "Marble global only.").messageId!;
  let { worker } = await startWorker(cake, global.turn, {
    projectPath: cake.folders.project("north"),
  });
  const call = async (command: string, input: object) => {
    worker = await run(cake, worker, command, input);
    return received(worker);
  };

  expect(await call("todos.list", {})).toContain("Repair the north gate");
  expect(received(worker)).not.toContain("south");
  // The parent knows only the short ID.
  for (const id of [northTodo, northTodo.slice(-8)])
    expect(await call("todos.read", { id })).toContain("Its hinge is loose.");
  const own = await search(cake, worker, { query: "marble" }, "Marble north only.");
  worker = own.turn;
  const northId = match(own.found, "Marble north only.").messageId!;
  expect(own.found).not.toMatch(/south|global|private/);
  expect(await call("memory.read", { messageId: northId })).toContain("Marble north only.");
  const topics = {
    own: topicOf(own.found, "Marble north only."),
    foreign: [
      topicOf(south.found, "Marble south only."),
      topicOf(global.found, "Marble global only."),
    ],
  };
  expect(await call("memory.discussed", { on: "today" })).toContain(topics.own);
  for (const id of topics.foreign) expect(received(worker)).not.toContain(id);
  // The side chat goes on with the main chat's topic, which still shows nothing of it.
  expect(topicOf(aside.found, "Marble in private.")).toBe(topics.own);
  expect(await call("memory.read", { subjectId: topics.own })).toContain("North noted.");
  expect(received(worker)).not.toMatch(/in private|Aside/);
  expect(await call("memory.query", { sql: "SELECT id, text FROM messages" })).toContain(
    "Marble north only.",
  );
  expect(received(worker)).not.toMatch(/south only|global only|private/i);

  const southPath = cake.folders.project("south");
  for (const [command, input] of [
    ["todos.list", { projectPath: southPath }],
    ["todos.read", { id: southTodo }],
    ["todos.read", { ids: [southTodo] }],
    ["todos.read", { id: southTodo.slice(-8) }],
    ...["south", southPath, "cake-chat"].flatMap((project) => [
      ["memory.search", { query: "marble", project }] as const,
      ["memory.query", { sql: "SELECT id, text FROM messages", project }] as const,
      ["memory.discussed", { on: "today", project }] as const,
      ["memory.read", { messageId: southId, project }] as const,
    ]),
    ...[southId, globalId, privateId].map((messageId) => ["memory.read", { messageId }] as const),
    ...[...topics.foreign, southTodo].map((subjectId) => ["memory.read", { subjectId }] as const),
  ] as const) {
    const result = await call(command, input);
    const label = `${command} ${JSON.stringify(input)}: ${result}`;
    expect(result, label).not.toMatch(
      /Marble (?:south|global) only|Marble in private|south gate|lock is stuck/,
    );
    expect(result, label).toMatch(
      /can only (?:read|access)|unknown (?:message|topic|subject|to-do)/i,
    );
  }
  worker.say("Looked up the gate.").end();
});

it("cannot change anything or start an agent", async () => {
  const cake = await startWithTodos();
  await openProjectChat(cake, "north");
  await inProjectChat(cake, "Marble north only.", "North noted.");
  const { found, turn } = await search(
    cake,
    await ask(cake, "Message Project Chat", "Check the gate"),
    { query: "marble" },
    "Marble north only.",
  );
  const topicId = topicOf(found, "Marble north only.");
  const { messageId } = match(found, "Marble north only.");
  const help = await run(cake, turn, "subagents.start.help", {});
  for (const [command] of reads) expect(received(help)).toContain(command);
  let { worker, handleId } = await startWorker(cake, help, {
    projectPath: cake.folders.project("north"),
  });
  const before = (await cake.savedState()).projects;
  const workspacePath = cake.folders.project("north");
  for (const [command, input] of [
    ["todos.create", { title: "New", description: "" }],
    ["todos.update", { id: northTodo, expectedRevision: 0, state: "done" }],
    ["todos.update-many", { updates: [{ id: northTodo, expectedRevision: 0, state: "done" }] }],
    ["todos.select", { selectedId: northTodo }],
    ["todos.snooze", { id: northTodo, expectedRevision: 0, until: "2099-01-01T12:00:00.000Z" }],
    ["todos.unsnooze", { id: northTodo, expectedRevision: 0 }],
    ["todos.promote-topic", { topicId, title: "Promoted" }],
    ["todos.recommend", { items: [{ id: northTodo, reason: "First.", nextStep: "Do it." }] }],
    ["memory.set-subject", { newTopic: "Something else" }],
    ["memory.link", { messageId, subjectId: northTodo }],
    ["memory.rename-topic", { topicId, title: "Renamed" }],
    ["memory.recall", { question: "What about the marble?" }],
    ["sessions.create", { workspacePath, name: "New", initialPrompt: "Go" }],
    ["sessions.fork", { workspacePath, name: "New", initialPrompt: "Go" }],
    ["sessions.send", { sessionId: handleId, text: "Go" }],
    ["subagents.start", { task: "Go" }],
    ["subagents.follow-up", { handleId, text: "Go" }],
  ] as const) {
    worker = await run(cake, worker, command, input);
    expect(received(worker), command).toMatch(refused);
  }
  // Help names the same commands.
  worker = await run(cake, worker, "todos", {});
  expect(received(worker)).toMatch(/list[\s\S]*read/);
  expect(received(worker)).not.toMatch(/create|update|snooze|select|recommend|promote/);
  worker = await run(cake, worker, "memory", {});
  expect(received(worker)).toMatch(/search[\s\S]*read/);
  expect(received(worker)).not.toMatch(/set-subject|rename|recall|memory\.link/);
  expect((await cake.savedState()).projects).toEqual(before);
  const after = await search(cake, worker, { query: "marble" }, "Marble north only.");
  expect(topicOf(after.found, "Marble north only.")).toBe(topicId);
  after.turn.say("Checked.").end();
});

it("has no to-dos or memory without its chat's own project, with allowMutations, or in Cake Chat", async () => {
  const cake = await startWithTodos();
  const denied = async (turn: Turn, input: object) => {
    let { worker } = await startWorker(cake, turn, input);
    for (const [command, args] of reads) {
      worker = await run(cake, worker, command, args);
      // Pi does not even offer cake to a worker that has nothing to read with it.
      expect(received(worker), command).toMatch(/Unknown Cake command|Tool cake not found/);
      expect(received(worker), command).not.toMatch(/gate|Marble/);
    }
    worker.say("Nothing to read.").end();
  };
  const projectPath = cake.folders.project("north");
  await openProjectChat(cake, "north");
  await inProjectChat(cake, "Marble north only.", "North noted.");
  for (const input of [
    {},
    { projectPath: cake.folders.project("south") },
    { projectPath, allowMutations: true },
  ])
    await denied(await ask(cake, "Message Project Chat", "Look at this"), input);
  await openCakeChat(cake);
  await denied(await ask(cake, "Message Cake Chat", "Look at this"), { projectPath });
});

it("still reads its project, and only that, in a follow-up after a restart", async () => {
  const cake = await startWithTodos();
  await openProjectChat(cake, "north");
  const { worker, handleId } = await startWorker(
    cake,
    await ask(cake, "Message Project Chat", "Check the gate"),
    { projectPath: cake.folders.project("north") },
  );
  worker.say("Checked.").end();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
  await cake.restart();
  await openProjectChat(cake, "north");
  const text = "Read the gate again.";
  const follow = await launch(
    cake,
    await ask(cake, "Message Project Chat", "Check it again"),
    "subagents.follow-up",
    { handleId, text },
    text,
  );
  await finish(follow.parent);
  let turn = await run(cake, follow.worker, "todos.read", { id: northTodo });
  expect(received(turn)).toContain("Its hinge is loose.");
  turn = await run(cake, turn, "todos.read", { id: southTodo });
  expect(received(turn)).toMatch(/unknown to-do/i);
  turn = await run(cake, turn, "todos.update", { id: northTodo, expectedRevision: 0, title: "X" });
  expect(received(turn)).toMatch(refused);
  turn.say("Checked again.").end();
});

it("gives a Claude subagent the same reads and refusals", async () => {
  const claude: ApplicationState["modelPresets"][number] = {
    id: "10000000-0000-4000-8000-0000000000c1",
    name: "Claude",
    integration: "cake.claude",
    provider: "claude",
    modelId: "default",
    thinkingLevel: "off",
    fastMode: false,
  };
  const cake = await startWithTodos({
    presets: [claude],
    files: async ({ home, state }) => {
      await mkdir(state, { recursive: true });
      await writeFile(
        join(state, "builtin-integrations.json"),
        JSON.stringify({ version: 1, enabled: ["cake.claude"] }),
      );
      Object.assign(process.env, installFakeClaude(home).env);
    },
  });
  await openProjectChat(cake, "north");
  await inProjectChat(cake, "Marble north only.", "North noted.");
  let turn = await ask(cake, "Message Project Chat", "Ask Claude");
  let handleId: string | undefined;
  // The fake runs the command it is told to and answers with the result.
  const claudeSays = async (command: string, input: object) => {
    const text = `Call ${JSON.stringify({ command, input })}`;
    turn = handleId
      ? await run(cake, await onlyProgress(cake, turn), "subagents.follow-up", { handleId, text })
      : await run(cake, turn, "subagents.start", {
          task: text,
          projectPath: cake.folders.project("north"),
          model: "Claude",
        });
    handleId ??= /"handleId":"([0-9a-f]{8})"/.exec(received(turn))?.[1];
    expect(handleId, received(turn)).toBeTruthy();
    // The report starts a turn of its own.
    turn.say("Waiting for Claude.").end();
    turn = await cake.model.nextTurn();
    return received(turn);
  };
  expect(await claudeSays("todos.list", {})).toContain("Repair the north gate");
  expect(received(turn)).not.toContain("south gate");
  expect(await claudeSays("todos.read", { id: northTodo.slice(-8) })).toContain("hinge is loose");
  expect(await claudeSays("memory.search", { query: "marble" })).toContain("Marble north only.");
  expect(await claudeSays("todos.read", { id: southTodo })).toMatch(/unknown to-do/i);
  expect(await claudeSays("todos.list", { projectPath: cake.folders.project("south") })).toContain(
    "can only read the project it was started for",
  );
  expect(await claudeSays("memory.search", { query: "marble", project: "south" })).toContain(
    "can only access their own project",
  );
  expect(await claudeSays("memory.recall", { question: "What about it?" })).toMatch(refused);
  expect(
    await claudeSays("todos.update", { id: northTodo, expectedRevision: 0, state: "done" }),
  ).toMatch(refused);
  await finish(await onlyProgress(cake, turn));
});

it("gives a chat's read-only fork the same reads and refusals", async () => {
  const cake = await startWithTodos({
    files: async ({ project }) => {
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          ["-c", "user.name=Cake", "-c", "user.email=cake@example.test", ...args],
          { cwd: project("north") },
        );
      git("init", "-b", "main");
      git("commit", "--allow-empty", "-m", "base");
    },
  });
  await openProjectChat(cake, "north");
  await inProjectChat(cake, "Marble north only.", "North noted.");
  const task = "Look at the gate.";
  const { parent, worker } = await launch(
    cake,
    await ask(cake, "Message Project Chat", "Fork this"),
    "sessions.fork",
    {
      workspacePath: cake.folders.project("north"),
      worktreeName: "gate",
      name: "Gate",
      initialPrompt: task,
      resultDelivery: "notification",
    },
    task,
  );
  parent.say("Forked.").end();
  let turn = await run(cake, worker, "todos.read", { id: northTodo });
  expect(received(turn)).toContain("Its hinge is loose.");
  turn = (await search(cake, turn, { query: "marble" }, "Marble north only.")).turn;
  for (const [command, input, answer] of [
    ["todos.read", { id: southTodo }, /unknown to-do/i],
    ["memory.search", { query: "marble", project: "south" }, /can only access their own project/],
    ["memory.search", { query: "marble", project: "cake-chat" }, /can only access their own/],
    ["todos.update", { id: northTodo, expectedRevision: 0, state: "done" }, refused],
    ["memory.set-subject", { newTopic: "Something else" }, refused],
    ["memory.recall", { question: "What about it?" }, refused],
  ] as const) {
    turn = await run(cake, turn, command, input);
    expect(received(turn), command).toMatch(answer);
  }
  turn.say("Looked.").end();
});
