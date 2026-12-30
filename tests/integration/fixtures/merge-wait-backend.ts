import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Cause, Effect, Layer, Schedule, Stream } from "effect";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import type { SessionFamilyDocument } from "../../../src/contracts/session-families/session-family-document";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../../src/contracts/application/application-data";
import { sessionReference } from "../../../src/contracts/project-sessions/session-reference";
import type { JsonObject } from "../../../src/contracts/serialization/json-contract";
import * as agentControl from "../../../src/domain/application/agentControl";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { acquireAvailable } from "../../../src/domain/cake-chats/cakeChatTargets";
import { runPass as deliver } from "../../../src/domain/session-families/sessionFamilies";
import { runPass as land } from "../../../src/domain/worktrees/autoMerge";
import * as scheduledMessages from "../../../src/domain/scheduled-messages/scheduledMessages";
import { observeOperations } from "../../../src/domain/worktrees/worktreeLandings";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import {
  fixtureCakeCall,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "../../electron/fixtures/fixture-model";
import { pi } from "../../fixtures/integration-acceptance";

// The production backend with its real stores. A Project Chat delegates tasks in worktrees, and
// some of them wait for the work of another one. Pi is real and talks to a local model server.
const home = process.env.CAKE_HOME;
assert.ok(home && home === process.env.HOME);
const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
const project = join(home, "project");
const chat = {
  kind: "cake-chat" as const,
  sessionId: projectChatSessionId(project),
  title: "Project Chat",
};

/** A message that makes the model call Cake once, and then say this. */
const call = (command: string, input: object, say: string) =>
  `CALL ${JSON.stringify({ command, input })} THEN ${say}`;
/** Cake takes no shorter answer for a result. */
const answer = (say: string) => `This is my whole answer: ${say}`;
const goOn = "GO ON WITH THE TASK";

interface Message {
  readonly role: string;
  readonly content: string | readonly { readonly text?: string }[];
}
const textOf = ({ content }: Message) =>
  typeof content === "string" ? content : content.map(({ text = "" }) => text).join("");
const git = (directory: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
const commit = (directory: string, file: string) => {
  writeFileSync(join(directory, file), file);
  git(directory, "add", file);
  git(directory, "commit", "-m", file);
};
/** What a session does before it says this. */
const before = new Map<string, () => void>();
/** Every message that a model got, and what Cake answered to its calls. */
const heard: string[] = [];
const server = await startFixtureModelServer({
  assistant: (body) => {
    const { messages } = JSON.parse(body) as { readonly messages: readonly Message[] };
    const last = messages.at(-1);
    assert.ok(last);
    const asked = textOf(messages.findLast(({ role }) => role === "user") ?? last);
    heard.push(textOf(last));
    const [, invocation, say] = /CALL (\{.*\}) THEN ([^\n]*)/.exec(asked) ?? [];
    if (last.role === "tool") {
      before.get(say ?? "")?.();
      return fixtureTextReply(answer(say ?? "Done"));
    }
    if (invocation) return fixtureCakeCall(`call-${heard.length}`, JSON.parse(invocation));
    if (asked.includes(goOn))
      return fixtureTextReply(answer(`Went on: ${/"end":"([a-z-]+)"/.exec(asked)?.[1]}.`));
    return fixtureTextReply("Noted");
  },
});
await Promise.all([
  mkdir(project),
  mkdir(paths.state),
  writeFixtureModels(home, { baseUrl: server.baseUrl }),
]);
git(project, "init", "-b", "main");
git(project, "config", "user.email", "cake@example.test");
git(project, "config", "user.name", "Cake Test");
git(project, "commit", "--allow-empty", "-m", "base");
const timestamp = new Date(0).toISOString();
await writeFile(
  join(paths.state, "application.json"),
  JSON.stringify({
    version: 7,
    data: {
      ...defaultApplicationState(),
      projects: [
        {
          path: project,
          name: "Project",
          addedAt: timestamp,
          lastOpenedAt: timestamp,
          autoMergeEnabled: true,
          settings: defaultProjectSettings(),
        },
      ],
      modelPresets: [pi],
      defaultModelPresetId: pi.id,
    },
  }),
);

const until = <A, E, R>(what: string, read: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
  read.pipe(
    // test-time: process — Read Git and session state after a separate merge worker changes it.
    Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: done }),
    Effect.timeout("30 seconds"),
    Effect.tapError(() => Effect.sync(() => console.error(heard.slice(-8)))),
    Effect.catch((error) => Effect.die(new Error(`${what}: ${String(error)}`, { cause: error }))),
  );
/** Several passes of the workers that deliver, land and ask for attention. */
const settle = deliver().pipe(Effect.andThen(land()), Effect.repeat({ times: 3 }));
const invoke = (command: string, input: JsonObject) =>
  agentControl.invoke(command, input, chat).pipe(Effect.map((result) => JSON.stringify(result)));

type Session = SessionFamilyDocument["spawnedSessions"][number];
const infoOf = ({ sessionId }: Pick<Session, "sessionId">) =>
  invoke("sessions.info", { sessionId });
const idle = (sessionId: string) =>
  until(
    `${sessionId} is idle`,
    // Nobody finds it until its first message is saved.
    infoOf({ sessionId }).pipe(Effect.orElseSucceed(() => "")),
    (info) => /"outcome"|waiting-for-session/.test(info) && !info.includes('"running"'),
  );

/** Has the Project Chat delegate a task in a worktree, and returns once its first turn is over. */
const delegate = Effect.fn("Test.delegate")(function* (title: string, initialPrompt = "Hello") {
  const storage = yield* SessionFamilyStorage;
  const spawned = storage
    .state()
    .pipe(Effect.map((state) => state.spawnedSessions.find((session) => session.title === title)));
  yield* (yield* acquireAvailable(chat.sessionId)).prompt(
    call(
      "sessions.create",
      {
        workspacePath: project,
        name: title,
        initialPrompt,
        worktreeName: title.toLowerCase().replaceAll(" ", "-"),
        newTodo: true,
        resultDelivery: "reply",
      },
      "Delegated",
    ),
  );
  const session = yield* until(`${title} is delegated`, spawned, (found) => found !== undefined);
  assert.ok(session);
  yield* idle(session.sessionId);
  return session;
});
/** What a session waits for, as the app window gets it. */
const waitOf = Effect.fn("Test.waitOf")(function* ({ sessionId }: Session) {
  const [update] = yield* (yield* observeOperations()).pipe(Stream.take(1), Stream.runCollect);
  return update?.mergeWaits.find((wait) => wait.sessionId === sessionId)?.waitsFor;
});
const waitFor = (session: Session, say: string) =>
  call(
    "sessions.schedule",
    { text: `${goOn} (${say})`, when: { type: "session-merged", sessionId: session.sessionId } },
    say,
  );
const send = (session: Session, text: string) =>
  invoke("sessions.send", {
    sessionId: session.sessionId,
    text,
    delivery: "prompt",
    resultDelivery: "ignore",
  });
const waits = Effect.fn("Test.waits")(function* (session: Session, title: string) {
  assert.equal((yield* waitOf(session))?.title, title);
  const info = yield* infoOf(session);
  assert.match(info, /"status":"waiting-for-session"/);
  assert.ok(info.includes(`"title":"${title}"`), info);
  assert.match(yield* invoke("sessions.list", { limit: 50 }), /waiting-for-session/);
});
const todoOf = Effect.fn("Test.todoOf")(function* ({ sessionId }: Session) {
  return (yield* ApplicationState)
    .snapshot()
    .projects[0]?.todos?.items.find(({ associations }) =>
      associations.some((link) => link.kind === "session" && link.sessionId === sessionId),
    );
});
/** Commits work in the session's worktree, and has it declare that work ready. */
const merge = Effect.fn("Test.merge")(function* (session: Session, file: string) {
  commit(session.workingDirectory, file);
  const readiness = { readyToMerge: true, taskCompleted: true, validationPassed: true };
  yield* send(session, call("worktrees.reportReadiness", readiness, "It is ready"));
  yield* until(
    `${file} is on main`,
    Effect.sync(() => git(project, "log", "--format=%s", "main")),
    (log) => log.split("\n").includes(file),
  );
});
/** It is woken once, with this end, and its Project Chat hears how the task ends. */
const wokenBy = Effect.fn("Test.wokenBy")(function* (session: Session, say: string, end: string) {
  const wakes = () => heard.filter((text) => text.trimEnd().endsWith(`${goOn} (${say})`));
  yield* until(`${say}: woken`, Effect.sync(wakes), (found) => found.length > 0);
  yield* until(
    `${say}: reported`,
    Effect.sync(() => heard.filter((text) => reportsFrom(session, text, `Went on: ${end}.`))),
    (found) => found.length > 0,
  );
  yield* settle;
  const [wake = "", ...more] = wakes();
  assert.deepEqual(more, []);
  assert.ok(wake.includes(`"end":"${end}"`), wake);
  assert.equal(yield* waitOf(session), undefined);
  assert.deepEqual(
    yield* until(
      "the delivered wake is retired",
      scheduledMessages.list(session.sessionId),
      (items) => items.length === 0,
    ),
    [],
  );
});
const reportsFrom = ({ sessionId }: Session, text: string, report: string) =>
  text.includes(`[Agent ${sessionReference(sessionId)} · `) && text.includes(report);

const attempt = <A, E, R>(name: string, scenario: Effect.Effect<A, E, R>) =>
  scenario.pipe(
    Effect.scoped,
    Effect.matchCause({
      onFailure: (cause) =>
        console.log(`merge-wait-${name}-failed ${JSON.stringify(Cause.pretty(cause))}`),
      onSuccess: () => console.log(`merge-wait-${name}-ok`),
    }),
  );
const ready = Effect.gen(function* () {
  yield* (yield* BackendRecovery).awaitReady();
});
/** One lifetime of Cake. */
const backend = Layer.unwrap(
  Effect.sync(() => makeBackendLive({ paths, homeDirectory: home }, () => Layer.empty)),
);

const merged = Effect.gen(function* () {
  const base = yield* delegate("Merge first");
  const worktrees = join(home, ".project-worktrees");
  before.set("after the first", () => {
    const own = readdirSync(worktrees).find((name) => name.startsWith("merge-second"));
    assert.ok(own);
    commit(join(worktrees, own), "second");
  });
  const waiter = yield* delegate("Merge second", waitFor(base, "after the first"));
  yield* waits(waiter, "Merge first");
  yield* settle;
  // Its commits are not merged. It has a next step, so nobody is asked to review a finished task.
  assert.equal(git(waiter.workingDirectory, "log", "-1", "--format=%s"), "second");
  const todo = yield* todoOf(waiter);
  assert.ok(todo && !todo.needsAttention, JSON.stringify(todo));

  // A message in between gets its answer, and the session goes back to waiting.
  yield* send(waiter, "How is it going?");
  yield* until(
    "it answered",
    Effect.sync(() => heard.some((text) => text.includes("How is it going?"))),
    (answered) => answered,
  );
  yield* idle(waiter.sessionId);
  yield* waits(waiter, "Merge first");

  // The other one can't wait for it as well.
  yield* send(base, waitFor(waiter, "in a circle"));
  yield* until(
    "the circle is refused",
    Effect.sync(() => heard.some((text) => text.includes("itself waits for this session"))),
    (refused) => refused,
  );
  assert.equal(yield* waitOf(base), undefined);
  yield* idle(base.sessionId);

  yield* merge(base, "first");
  yield* wokenBy(waiter, "after the first", "merged");

  const late = yield* delegate("Merge third", waitFor(base, "after it merged"));
  yield* wokenBy(late, "after it merged", "merged");
});
const closed = Effect.gen(function* () {
  const base = yield* delegate("Give up");
  const waiter = yield* delegate("Build on it", waitFor(base, "after giving up"));
  yield* waits(waiter, "Give up");
  yield* invoke("sessions.resolve", {
    targets: [{ kind: "project", sessionId: base.sessionId }],
    resolved: true,
  });
  yield* wokenBy(waiter, "after giving up", "not-merged");
});

try {
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* ready;
      yield* attempt("merged", merged);
      yield* attempt("closed", closed);
    }).pipe(Effect.scoped, Effect.provide(backend)),
  );
  let left: { base: Session; waiter: Session } | undefined;
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* ready;
      const base = yield* delegate("Merge after the restart");
      const waiter = yield* delegate("Wait through it", waitFor(base, "after the restart"));
      yield* waits(waiter, "Merge after the restart");
      left = { base, waiter };
    }).pipe(Effect.scoped, Effect.provide(backend)),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* ready;
      assert.ok(left);
      const { base, waiter } = left;
      yield* attempt(
        "restarted",
        Effect.gen(function* () {
          yield* waits(waiter, "Merge after the restart");
          yield* merge(base, "restarted");
          yield* wokenBy(waiter, "after the restart", "merged");
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(backend)),
  );
} finally {
  await server.close();
}
process.exit(0);
