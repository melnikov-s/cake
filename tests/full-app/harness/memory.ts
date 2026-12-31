import { SessionManager } from "@earendil-works/pi-coding-agent";
import { screen, waitFor, within } from "@testing-library/react";
import { expect, vi } from "vitest";
import type { ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { workingDirectorySessionPath } from "../../../src/services/storage/session-files";
import { fixtureAnswer } from "../../fixtures/pi-model";
import { newSession, openProjectChat, showMySessions, showTodos } from "./navigation";
import { type CakeData, type RunningCake, startCake } from "./start-cake";
type Turn = Awaited<ReturnType<RunningCake["model"]["nextTurn"]>>;
type Folders = Parameters<NonNullable<CakeData["files"]>>[0];

const conversation = () => within(screen.getByRole("region", { name: "Conversation" }));
/** Waits until the open chat shows a text. Cake can replace the whole view while it opens. */
const shows = (text: string) => waitFor(() => conversation().getByText(text));
/**
 * Waits until a permanent chat has a text that its agent wrote in a turn which other agents
 * started. The user finds it in a minimized row of background work.
 */
async function showsInBackground(cake: RunningCake, text: string) {
  const rows = (expanded: boolean) =>
    conversation().queryAllByRole("button", { name: /^Background work/, expanded });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
  await waitFor(() => expect(rows(false)).not.toHaveLength(0));
  expect(conversation().queryByText(text)).toBeNull();
  for (const row of rows(false)) await cake.user.click(row);
  await shows(text);
  for (const row of rows(true)) await cake.user.click(row);
}
const composer = (name: string) => screen.findByRole("combobox", { name }, { timeout: 5000 });
const received = (turn: Turn) => {
  const { content } = turn.messages.at(-1)!;
  if (Array.isArray(content)) return content.map((part) => part.text).join("\n");
  return typeof content === "string" ? content : JSON.stringify(content);
};

/** Says something in the open chat and lets the agent answer. */
async function say(cake: RunningCake, chat: string, text: string, answer: string) {
  await cake.user.type(await composer(chat), `${text}{Enter}`);
  (await cake.model.nextTurn()).say(answer).end();
  await shows(answer);
}
const inSession = (cake: RunningCake, text: string, answer: string) =>
  say(cake, "Message", text, answer);
const inProjectChat = (cake: RunningCake, text: string, answer: string) =>
  say(cake, "Message Project Chat", text, answer);

/** Starts a session of the user's own. Its first message becomes its title. */
async function startSession(cake: RunningCake, title: string, answer: string) {
  await newSession(cake);
  await inSession(cake, title, answer);
}
/** Opens a session that has `said` on screen. The message field takes focus when it is ready. */
const openSession = async (cake: RunningCake, title: string, said: string) => {
  await cake.user.click(
    await (await showMySessions(cake)).findByRole("button", { name: new RegExp(`^${title}`) }),
  );
  await shows(said);
  const field = await composer("Message");
  await waitFor(() => expect(document.activeElement).toBe(field));
};
/** Lets the agent whose turn it is run a Cake command, and gives the turn with the result. */
async function run(cake: RunningCake, turn: Turn, command: string, input: object) {
  turn.call("cake", { command, input }).end();
  return cake.model.nextTurn();
}

/** The parent is still coordinating work, not delivering a result to the user. */
async function onlyProgress(cake: RunningCake, turn: Turn) {
  const next = await run(cake, turn, "messages.no-result", {});
  expect(received(next)).toContain('"noResult":true');
  return next;
}

/**
 * The agent that is answering searches until the result has `expected`, because Cake may save a
 * message a moment after it was said. Only a matching message row counts.
 */
async function search(
  cake: RunningCake,
  turn: Turn,
  input: {
    readonly query: string;
    readonly subjectId?: string;
    readonly project?: string;
    readonly roles?: string[];
    readonly limit?: number;
  },
  expected: string | readonly string[],
) {
  const rows = typeof expected === "string" ? [expected] : expected;
  let next = turn;
  return vi.waitFor(
    async () => {
      next = await run(cake, next, "memory.search", input);
      const output = received(next);
      expect(output).toContain("Searched ");
      for (const text of rows)
        expect(match(output, text).messageId, `Missing row: ${text}\n${output}`).toBeTruthy();
      return { turn: next, found: output };
    },
    { timeout: 4000 },
  );
}
/** The user asks Project Chat something, and its agent looks it up before it answers. */
async function askProjectChat(cake: RunningCake) {
  // A restart can replace the rail during the first click. Retry navigation only,
  // never the prompt or a tool call, while the original Cake Chat is still visible.
  await openProjectChat(cake);
  await waitFor(
    async () => {
      if (screen.queryByRole("combobox", { name: "Message Cake Chat" }))
        await openProjectChat(cake);
      expect(screen.getByRole("combobox", { name: "Message Project Chat" })).toBeTruthy();
    },
    { timeout: 5000, interval: 200 },
  );
  await cake.user.type(await composer("Message Project Chat"), "Look that up{Enter}");
  return cake.model.nextTurn();
}
const lookUp = async (cake: RunningCake, query: string, expected: string | readonly string[]) =>
  search(cake, await askProjectChat(cake), { query }, expected);
async function finish(turn: Turn) {
  turn.say("Looked it up.").end();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
}

// The title of the topic, session or worker can itself be the first message.
const isHit = (line: string, text: string) =>
  /^  [ma]\d+ /.test(line) && line.slice(line.indexOf(": ") + 2) === text;
/** The line of a search result with this text, and the ID that `memory.read` takes. */
function match(found: string, text: string) {
  const line = found.split("\n").find((item) => isHit(item, text)) ?? "";
  return { line, messageId: /\b[ma]\d+\b/.exec(line)?.[0] };
}
/** The line of the to-do or topic that a search result lists this text under. */
function subjectOf(found: string, text: string) {
  const lines = found.split("\n");
  const index = lines.findIndex((line) => isHit(line, text));
  return lines.slice(0, Math.max(index, 0)).findLast((line) => /^\S/.test(line));
}
/** Agents read the ID of a session or to-do in full, or only its last 8 characters. */
const shownId = (id: string) => `(?:${encodeURIComponent(id)}|${id.slice(-8)})`;
const link = (sessionId: string) => new RegExp(`cake://session/${shownId(sessionId)}\\?message=.`);
function topicOf(found: string, text: string) {
  const id = /^topic (\S+) /.exec(subjectOf(found, text) ?? "")?.[1];
  expect(id, found).toBeTruthy();
  return id!;
}
/** Who said what, in the order `memory.read` gives it. */
const dialogue = (result: string) =>
  [...result.matchAll(/^m\d+ (user|assistant)\b.*((?:\n {2}.*)+)/gm)].map(
    ([, role, text]) => `${role}: ${text!.trim()}`,
  );

/** Saves a session from before Cake remembered sessions. */
function saveOldSession({ project, piSessions }: Folders, title: string, texts: string[]) {
  const session = SessionManager.create(
    project(),
    workingDirectorySessionPath(project(), piSessions),
  );
  session.appendModelChange("fixture", "fixture-model");
  session.appendSessionInfo(title);
  for (const [index, text] of texts.entries()) {
    const timestamp = Date.parse("2026-01-05T12:00:00Z") + index * 60_000;
    const thought = { type: "thinking" as const, thinking: "Perhaps walnut." };
    session.appendMessage(
      index % 2
        ? { ...fixtureAnswer(text, [thought, { type: "text", text }]), timestamp }
        : { role: "user", content: text, timestamp },
    );
  }
  return session;
}
// The worker can reach the provider before or after its parent's tool result.
async function launch(cake: RunningCake, turn: Turn, command: string, input: object, task: string) {
  const first = await run(cake, turn, command, input);
  if (first.messages.at(-1)?.role === "tool")
    expect(received(first)).not.toMatch(/unknown cake command|invalid input|not supported/i);
  const next = await cake.model.nextTurn();
  const [parent, worker] =
    first.messages.at(-1)?.role === "tool" ? ([first, next] as const) : ([next, first] as const);
  expect(received(worker)).toContain(task);
  return { parent, worker };
}

/** Starts Cake with such sessions, all of them under one to-do. Each title has its messages. */
async function startWithOldSessions(todo: string, sessions: Record<string, string[]>) {
  const id = "00000000-0000-4000-8000-000000000011";
  const associations: ProjectTodo["associations"][number][] = [];
  const cake = await startCake({
    files: async (folders) => {
      for (const [title, texts] of Object.entries(sessions)) {
        const session = saveOldSession(folders, title, texts);
        const sessionId = session.getSessionId();
        associations.push({ kind: "session", sessionId, title });
      }
    },
    state: ({ projects }) => {
      const item: ProjectTodo = {
        id,
        title: todo,
        description: "",
        status: "",
        state: "open",
        revision: 0,
        associations,
      };
      const todos = { sequence: 0, selectedId: null, deliveryToken: null, pending: [] };
      return {
        projects: projects.map((project) => ({ ...project, todos: { ...todos, items: [item] } })),
      };
    },
  });
  return { cake, id };
}
/** Opens Project Chat with only the messages of one to-do. */
async function showTodo(cake: RunningCake, title: string) {
  await openProjectChat(cake);
  const todo = (await showTodos(cake)).getByRole("button", { name: title });
  // Another click would show the whole chat again.
  if (todo.getAttribute("aria-pressed") !== "true") await cake.user.click(todo);
}

export {
  launch,
  conversation,
  shows,
  showsInBackground,
  composer,
  received,
  inSession,
  inProjectChat,
  startSession,
  openSession,
  run,
  onlyProgress,
  search,
  askProjectChat,
  lookUp,
  finish,
  match,
  subjectOf,
  link,
  topicOf,
  dialogue,
  saveOldSession,
  startWithOldSessions,
  showTodo,
};
