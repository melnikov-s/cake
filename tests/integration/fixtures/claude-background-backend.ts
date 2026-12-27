import assert from "node:assert/strict";
import { Cause, Effect, Fiber, Option, Schema, Stream } from "effect";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import * as agentControl from "../../../src/domain/application/agentControl";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import type { SessionBinding } from "../../../src/services/storage/SessionBindingStorage";
import { startDelegation } from "./claude-delegation";

// Delegated Claude workers that end their turn while a command of theirs goes on. Each task is
// named after what then happens, and reports by itself, so that one failure hides no other.
const servers = ["served"];
const { project, fake, heard, git, until, backend, ready, delegate, requestOf, close } =
  await startDelegation((task) =>
    servers.includes(task)
      ? `FINISH THE TASK, LEAVE THE SERVER ${task}`
      : `FINISH THE TASK, LEAVE THE ${task === "quick" ? "QUICK" : "SLOW"} TESTS ${task}`,
  );
const chat = {
  kind: "cake-chat" as const,
  sessionId: projectChatSessionId(project),
  title: "Project Chat",
};
const running = (task: string) => `The ${task} tests are running`;
const passed = (task: string) => `The ${task} tests pass, and the change is ready.`;
/** What the Project Chat was told, apart from its own words in the same conversation. */
const told = (text: string) => heard.filter((message) => message.includes(text)).length;
const hears = (text: string) =>
  until(
    Effect.sync(() => told(text)),
    (count) => count > 0,
  );

/**
 * The Project Chat is told this, or was about to be: resolving a session that landed retires a
 * report that is still on its way.
 */
const reported = Effect.fn("Test.reported")(function* (task: SessionBinding, text: string) {
  const report = Effect.gen(function* () {
    if (told(text)) return text;
    const { turns, retainedResolution } = yield* (yield* SessionFamilyStorage).state();
    return [...turns, ...(retainedResolution?.turns ?? [])].find(
      ({ sessionId }) => sessionId === task.sessionId,
    )?.report?.text;
  });
  assert.equal(yield* until(report, (found) => found !== undefined), text);
});

const todoOf = Effect.fn("Test.todoOf")(function* ({ sessionId }: SessionBinding) {
  const { projects } = (yield* ApplicationState).snapshot();
  return projects[0]?.todos?.items.find(({ associations }) =>
    associations.some((link) => link.kind === "session" && link.sessionId === sessionId),
  );
});
const SessionInfo = Schema.Struct({
  status: Schema.String,
  session: Schema.Struct({ outcome: Schema.optional(Schema.String) }),
});
const Stopped = Schema.Struct({ status: Schema.String });
const SessionRows = Schema.Struct({
  sessions: Schema.Array(Schema.Struct({ sessionId: Schema.String, status: Schema.String })),
});
const statusOf = Effect.fn("Test.statusOf")(function* ({ sessionId }: SessionBinding) {
  const { status, session } = yield* agentControl
    .invoke("sessions.info", { sessionId }, chat)
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(SessionInfo)));
  const list = yield* agentControl.invoke("sessions.list", { limit: 50 }, chat);
  const { sessions } = yield* Schema.decodeUnknownEffect(SessionRows)(list);
  const row = sessions.find((found) => found.sessionId === sessionId);
  return { info: status, outcome: session.outcome, list: row?.status };
});
/** What Cake still keeps the session open for, if anything. */
const workOf = Effect.fn("Test.workOf")(function* ({ sessionId }: SessionBinding) {
  const live = yield* (yield* CakeSessionRuntimes).liveSessions();
  return live.find((session) => session.sessionId === sessionId && session.working);
});
/** What the session shows that matches, once it does. */
const answers = (task: SessionBinding, text: RegExp, whileRunning = true) =>
  until(
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* (yield* CakeSessionRuntimes).acquireSession(task.sessionId);
        const { parts, streaming } = yield* handle.snapshot();
        return streaming && !whileRunning ? undefined : text.exec(JSON.stringify(parts))?.[0];
      }),
    ).pipe(Effect.orElseSucceed(() => undefined)),
    (answer) => answer !== undefined,
  );
/** Waits until a turn has ended with this answer. */
const answerOf = (task: SessionBinding, text: string) => answers(task, new RegExp(text), false);
/** Starts a task, and returns once its turn has ended with the command still running. */
const leave = Effect.fn("Test.leave")(function* (name: string) {
  const task = yield* delegate(name);
  yield* answerOf(task, running(name));
  return task;
});
const assertUnreported = (name: string) =>
  Effect.sync(() =>
    assert.equal(told(running(name)), 0, "Project Chat was told that the task finished"),
  );
const assertUnasked = Effect.fn("Test.assertUnasked")(function* (task: SessionBinding) {
  const todo = yield* todoOf(task);
  assert.ok(todo);
  assert.ok(!todo.needsAttention, JSON.stringify(todo));
});
/** Several passes of the workers that deliver, land and ask for attention. */
const settle = Effect.sleep("3 seconds");
const assertUnfinished = Effect.fn("Test.assertUnfinished")(function* (
  task: SessionBinding,
  name: string,
) {
  yield* settle;
  yield* assertUnreported(name);
  yield* assertUnasked(task);
});
/** As without background work: the chat has the last words, and the to-do asks for a review. */
const assertFinished = Effect.fn("Test.assertFinished")(function* (
  task: SessionBinding,
  name: string,
) {
  yield* hears(running(name));
  const todo = yield* until(todoOf(task), (item) => item?.needsAttention === true);
  assert.match(todo?.attentionReason ?? "", /No validated merge readiness/);
  assert.notEqual((yield* statusOf(task)).info, "waiting-for-background");
});
const landed = Effect.fn("Test.landed")(function* ({ sessionId }: SessionBinding) {
  const request = yield* until(requestOf(sessionId), (found) =>
    ["landed", "failed"].includes(found?.state ?? ""),
  );
  assert.equal(request?.state, "landed", JSON.stringify(request));
  assert.equal(git("rev-parse", "HEAD"), request?.commit);
});

const report = (name: string, failure?: Cause.Cause<unknown>) =>
  console.log(
    failure
      ? `background-${name}-failed ${JSON.stringify(Cause.pretty(failure).slice(0, 1_000))}`
      : `background-${name}-ok`,
  );
const attempt = <A, E, R>(name: string, scenario: Effect.Effect<A, E, R>) =>
  scenario.pipe(
    Effect.scoped,
    Effect.matchCause({ onFailure: (cause) => report(name, cause), onSuccess: () => report(name) }),
  );

const scenarios = {
  resumed: Effect.gen(function* () {
    const task = yield* leave("resumed");
    const commit = git("-C", task.workingDirectory, "rev-parse", "HEAD");
    yield* settle;
    yield* attempt("no-report", assertUnreported("resumed"));
    yield* attempt("no-request", assertUnasked(task));
    const status = yield* statusOf(task);
    yield* attempt(
      "status",
      Effect.sync(() =>
        assert.deepEqual(status, {
          info: "waiting-for-background",
          outcome: undefined,
          list: "waiting-for-background",
        }),
      ),
    );
    fake.signal("resumed", "completed");
    fake.signal("resumed-answer", "now");
    yield* answers(task, /Refused: [^"]*|and the change is ready/).pipe(
      Effect.tap((answer) => Effect.sync(() => assert.equal(answer, "and the change is ready"))),
      (accepted) => attempt("readiness", accepted),
    );
    const declared = yield* requestOf(task.sessionId);
    assert.equal(declared?.commit, commit);
    // Not before the turn has ended.
    yield* settle;
    assert.equal((yield* requestOf(task.sessionId))?.state, "pending");
    fake.signal("resumed-end", "now");
    yield* landed(task);
    yield* reported(task, passed("resumed"));
    yield* assertUnreported("resumed");
  }),
  // The command ended, but only after Claude's last words.
  quick: Effect.gen(function* () {
    fake.signal("quick", "completed");
    const task = yield* delegate("quick");
    yield* answers(task, new RegExp(running("quick")));
    yield* assertUnfinished(task, "quick");
    fake.signal("quick-answer", "now");
    fake.signal("quick-end", "now");
    yield* landed(task);
    yield* reported(task, passed("quick"));
    assert.equal(told(running("quick")), 0);
  }),
  ended: Effect.gen(function* () {
    const task = yield* leave("ended");
    yield* assertUnfinished(task, "ended");
    fake.signal("ended", "stopped");
    yield* assertFinished(task, "ended");
  }),
  lost: Effect.gen(function* () {
    const task = yield* leave("lost");
    yield* assertUnfinished(task, "lost");
    fake.kill();
    yield* assertFinished(task, "lost");
    yield* hears("That work is lost");
  }),
  // A server ends at Claude Code's time limit, and Claude then gets a turn.
  served: Effect.gen(function* () {
    const task = yield* delegate("served");
    yield* answerOf(task, "The change is committed and checked.");
    yield* Effect.sleep("3 seconds");
    assert.equal((yield* requestOf(task.sessionId))?.state, "pending");
    fake.signal("served", "failed");
    fake.signal("served-answer", "now");
    yield* landed(task);
    yield* reported(task, "The change is ready. The served server reached its time limit.");
  }),
  // It is stopped between its turns.
  halted: Effect.gen(function* () {
    const task = yield* leave("halted");
    yield* until(statusOf(task), ({ info }) => info === "waiting-for-background");
    const stop = yield* agentControl.invoke("sessions.abort", { sessionId: task.sessionId }, chat);
    assert.equal(Schema.decodeUnknownSync(Stopped)(stop).status, "stopping");
    yield* until(statusOf(task), ({ info }) => info === "idle");
    assert.ok(fake.log().some(({ request }) => request?.subtype === "stop_task"));
    assert.equal((yield* statusOf(task)).outcome, "stopped");
    assert.equal(told(running("halted")), 0);
  }),
  // Resolving asks for no more than an idle session, as before.
  resolved: Effect.gen(function* () {
    const task = yield* leave("resolved");
    yield* until(statusOf(task), ({ info }) => info === "waiting-for-background");
    const resolution = yield* agentControl.invoke(
      "sessions.resolve",
      { targets: [{ kind: "project", sessionId: task.sessionId }], resolved: true },
      chat,
    );
    assert.match(JSON.stringify(resolution), /"sessionCount":1/);
    yield* until(workOf(task), (work) => work === undefined);
    yield* settle;
    assert.ok(!(yield* todoOf(task))?.needsAttention);
  }),
  revoked: Effect.gen(function* () {
    const before = git("rev-parse", "HEAD");
    const task = yield* leave("revoked");
    fake.signal("revoked", "completed");
    fake.signal("revoked-answer", "now");
    yield* until(requestOf(task.sessionId), (request) => request !== undefined);
    yield* agentControl.invoke("sessions.abort", { sessionId: task.sessionId }, chat);
    const request = yield* until(requestOf(task.sessionId), (found) => found?.state !== "pending");
    assert.equal(request?.state, "canceled", JSON.stringify(request));
    yield* Effect.sleep("3 seconds");
    assert.equal(git("rev-parse", "HEAD"), before);
    assert.equal((yield* statusOf(task)).info, "idle");
    assert.deepEqual(yield* workOf(task), undefined);
  }),
  // Someone else's message goes out at once, and cancels what was declared before it.
  joined: Effect.gen(function* () {
    const task = yield* leave("joined");
    yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* (yield* CakeSessionRuntimes).acquireSession(task.sessionId);
        // An open window hears that no turn runs any more, but not that one has settled.
        const heardOf = yield* handle.lifecycle.pipe(
          Stream.dropUntil(({ _tag }) => _tag === "TurnAccepted"),
          Stream.takeUntil(({ _tag }) => _tag === "Runtime" || _tag === "TurnSettled"),
          Stream.runLast,
          Effect.timeout("40 seconds"),
          Effect.forkScoped({ startImmediately: true }),
        );
        // The feed starts with the current state.
        yield* Effect.sleep("300 millis");
        yield* handle.prompt("Hello from the user");
        const last = Option.getOrThrow(yield* Fiber.join(heardOf));
        assert.ok(last._tag === "Runtime" && !last.streaming, JSON.stringify(last));
        assert.deepEqual(last.activeTurnIds, []);
      }),
    );
    yield* answerOf(task, "Echo: Hello from the user");
    yield* assertUnfinished(task, "joined");
    fake.signal("joined", "completed");
    fake.signal("joined-answer", "now");
    fake.signal("joined-end", "now");
    yield* landed(task);
    yield* reported(task, passed("joined"));
    assert.equal(told(running("joined")), 0);
    assert.ok(!(yield* todoOf(task))?.needsAttention);
  }),
};

let left: SessionBinding | undefined;
try {
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* ready;
      for (const [name, scenario] of Object.entries(scenarios)) yield* attempt(name, scenario);
      left = yield* leave("restarted");
      yield* attempt("before-restart", assertUnfinished(left, "restarted"));
    }).pipe(Effect.scoped, Effect.provide(backend)),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* ready;
      assert.ok(left);
      const task = left;
      yield* attempt(
        "restarted",
        assertFinished(task, "restarted").pipe(Effect.andThen(hears("That work is lost"))),
      );
    }).pipe(Effect.scoped, Effect.provide(backend)),
  );
} finally {
  await close();
}
process.exit(0);
