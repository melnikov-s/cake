import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runPass as deliver } from "../../../src/domain/session-families/sessionFamilies";
import { runPass as land } from "../../../src/domain/worktrees/autoMerge";
import { Cause, Deferred, Effect, Fiber, Option, Schema, Stream } from "effect";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import * as agentControl from "../../../src/domain/application/agentControl";
import * as mergeManager from "../../../src/domain/worktrees/mergeManager";
import * as mergeQueueDecisions from "../../../src/domain/worktrees/mergeQueueDecisions";
import * as sessionChats from "../../../src/domain/conversations/sessionChats";
import { sessionReference } from "../../../src/contracts/project-sessions/session-reference";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import type { SessionBinding } from "../../../src/services/storage/SessionBindingStorage";
import { startDelegation } from "./claude-delegation";

// Delegated Claude workers that end their turn while a command of theirs goes on. Each task is
// named after what then happens, and reports by itself, so that one failure hides no other.
const servers = ["served", "silent", "vanished", "cut", "unheard", "lost", "restarted", "doubtful"];
const latePaces = { quick: "QUICK", settling: "SETTLING", late: "LATE", unsaid: "LATE" };
const paces: Record<string, string> = {
  ...latePaces,
  chained: "CHAINED",
  fixed: "FIXED",
  steered: "STEERED",
};
/** Their Claude Code never says whether it is idle. */
const silent = ["silent", "vanished", "unsaid"];
/**
 * In a project with a check command, finished work goes through the merge queue. Every check adds a
 * line to `checks`, waits while `hold` exists, and fails with the words in `refuse`, except for what
 * `main` already has.
 */
const queued = process.env.CAKE_TEST_MERGE_QUEUE === "1";
const home = process.env.CAKE_HOME ?? "";
const checks = join(home, "checks");
const refuse = join(home, "refuse");
const hold = join(home, "hold");
const checked = () => (existsSync(checks) ? readFileSync(checks, "utf8").length : 0);
const finishTask = queued ? "FINISH THE TASK, CHECKED BY CAKE" : "FINISH THE TASK";
if (queued)
  writeFileSync(
    join(home, "check.sh"),
    `echo checked >> '${checks}'
while [ -e '${hold}' ]; do sleep 0.05; done
[ ! -e '${refuse}' ] || [ "$(git rev-parse HEAD)" = "$(git rev-parse main)" ] || { cat '${refuse}'; exit 1; }
`,
  );
const { project, fake, heard, git, until, backend, ready, delegate, requestOf, close } =
  await startDelegation(
    (task) =>
      servers.includes(task) || task === "dismissed"
        ? `${finishTask}, LEAVE THE ${task === "dismissed" ? "AGENT" : "SERVER"} ${task}`
        : `${finishTask}, LEAVE THE ${paces[task] ?? "SLOW"} TESTS ${task}`,
    queued ? { mergeCheckCommand: `sh '${home}/check.sh'`, mergeBatchMinutes: 0 } : {},
    `${finishTask}, LEAVE THE SLOW TESTS returnedAgain`,
  );
/** What Claude Code calls the work that a stopped task left running. */
const backgroundTaskOf: Record<string, string> = {
  halted: "local_bash",
  dismissed: "local_agent",
};
const chat = {
  kind: "cake-chat" as const,
  sessionId: projectChatSessionId(project),
  title: "Project Chat",
};
const running = (task: string) =>
  servers.includes(task)
    ? `The change is checked, and the ${task} server is running.`
    : `The ${task} tests are running`;
const passed = (task: string) => `The ${task} tests pass, and the change is ready.`;
const taskReported = (name: string) =>
  until(
    Effect.sync(() => fake.log()),
    (entries) => entries.some((entry) => entry.event === "task-reported" && entry.name === name),
  );
/** How a notice about a session that ended without a result quotes it. */
const quote = "Its last message: ";
/** What the Project Chat was told, apart from its own words and from such quotes. */
const told = (text: string) =>
  heard.filter((message) => message.replaceAll(quote + text, "").includes(text)).length;
const quoted = (text: string) => heard.filter((message) => message.includes(quote + text)).length;
const hears = (text: string) =>
  until(
    Effect.sync(() => told(text)),
    (count) => count > 0,
  );

/** The Project Chat is told this once, also if the session landed and was resolved before that. */
const reported = Effect.fn("Test.reported")(function* (text: string) {
  yield* hears(text);
  yield* deliver();
  assert.equal(told(text), 1);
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
/** How far the merge queue's checks were when each task began. */
const checkedBefore = new Map<string, number>();
/** Not since the task began either: a declaration keeps when it joined, and every check a line. */
const assertNeverQueued = Effect.fn("Test.assertNeverQueued")(function* (task: SessionBinding) {
  assert.equal((yield* requestOf(task.sessionId))?.queuedAt, undefined);
  assert.equal(checked(), checkedBefore.get(task.sessionId) ?? checked());
});
/** Starts a task, and returns once its turn has ended with the command still running. */
const leave = Effect.fn("Test.leave")(function* (name: string) {
  if (silent.includes(name)) fake.set({ silentAboutState: true });
  const before = checked();
  const task = yield* delegate(name);
  checkedBefore.set(task.sessionId, before);
  yield* answerOf(task, running(name));
  yield* until(
    statusOf(task),
    ({ info, list }) => info === "waiting-for-background" && list === info,
  );
  if (silent.includes(name)) fake.set({});
  return task;
});
/**
 * The background work reports, and Claude goes on with a turn of its own. The model answers once
 * Cake shows that turn: a real one never answers within milliseconds, and Cake would refuse a
 * readiness that is declared before it knows of the turn.
 */
const resume = Effect.fn("Test.resume")(function* (
  task: SessionBinding,
  name: string,
  late = false,
) {
  fake.signal(late ? `${name}-begin` : name, late ? "now" : "completed");
  yield* until(statusOf(task), ({ info }) => info === "running");
  fake.signal(`${name}-answer`, "now");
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
const settle = deliver().pipe(Effect.andThen(land()), Effect.repeat({ times: 2 }));
const assertUnfinished = Effect.fn("Test.assertUnfinished")(function* (
  task: SessionBinding,
  name: string,
) {
  yield* settle;
  yield* assertUnreported(name);
  yield* assertUnasked(task);
  yield* assertNeverQueued(task);
});
/**
 * The chat has the last words once, as the result or quoted in the report that the work is lost,
 * and the to-do asks for a review.
 */
const assertFinished = Effect.fn("Test.assertFinished")(function* (
  task: SessionBinding,
  name: string,
  lost = false,
) {
  const count = lost ? quoted : told;
  yield* until(
    Effect.sync(() => count(running(name))),
    (found) => found > 0,
  );
  yield* settle;
  assert.deepEqual([told(running(name)), quoted(running(name))], lost ? [0, 1] : [1, 0]);
  const todo = yield* until(todoOf(task), (item) => item?.needsAttention === true);
  assert.match(
    todo?.attentionReason ?? "",
    /No validated merge readiness|did not complete successfully|authorization expired/,
  );
  assert.notEqual((yield* statusOf(task)).info, "waiting-for-background");
});
const landed = Effect.fn("Test.landed")(function* ({ sessionId }: SessionBinding) {
  const request = yield* until(requestOf(sessionId), (found) =>
    ["landed", "failed"].includes(found?.state ?? ""),
  );
  if (!queued) {
    assert.equal(request?.state, "landed", JSON.stringify(request));
    return assert.equal(git("rev-parse", "HEAD"), request?.commit);
  }
  // Only the merge counts here. How the queue then resolves a session is not about waiting.
  assert.equal(request?.outcome?.merged, true, JSON.stringify(request));
  assert.ok(request.queuedAt, "It landed without the merge queue");
  assert.equal(git("rev-parse", "HEAD"), request.outcome.landedCommit);
  assert.ok(checked() > (checkedBefore.get(sessionId) ?? 0), "Nothing checked it");
});

/**
 * What was declared before the background work broke off is withdrawn: nothing
 * lands.
 */
const assertWithdrawn = Effect.fn("Test.assertWithdrawn")(function* (
  task: SessionBinding,
  head: string,
) {
  const request = yield* until(requestOf(task.sessionId), (found) => found?.state !== "pending");
  assert.equal(request?.state, "canceled", JSON.stringify(request));
  assert.equal(request.readyToMerge, false);
  yield* settle;
  assert.equal((yield* requestOf(task.sessionId))?.state, "canceled");
  assert.equal(git("rev-parse", "HEAD"), head);
  yield* assertNeverQueued(task);
});
/** This very session reports a failure with this text, once, after `since` messages. */
const hearsFailure = Effect.fn("Test.hearsFailure")(function* (
  task: SessionBinding,
  since: number,
  text: string,
) {
  const header = `[Agent ${sessionReference(task.sessionId)} · failed · `;
  const notices = () =>
    heard.slice(since).filter((message) => message.includes(header) && message.includes(text));
  yield* until(Effect.sync(notices), (found) => found.length > 0);
  yield* settle;
  assert.equal(notices().length, 1);
});
/** Claude's own turn declares readiness, and then ends in this way without being asked to. */
const broken = (name: string, end: string, reason?: string) =>
  Effect.gen(function* () {
    const head = git("rev-parse", "HEAD");
    const task = yield* leave(name);
    yield* resume(task, name);
    yield* answers(task, /and the change is ready/);
    assert.equal((yield* requestOf(task.sessionId))?.state, "pending");
    const since = heard.length;
    yield* assertNeverQueued(task);
    fake.signal(`${name}-end`, end);
    yield* assertWithdrawn(task, head);
    assert.equal(told(passed(name)), 0);
    yield* assertUnreported(name);
    assert.notEqual((yield* statusOf(task)).info, "waiting-for-background");
    if (reason) yield* hearsFailure(task, since, reason);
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
    yield* resume(task, "resumed");
    yield* answers(task, /Refused: [^"]*|and the change is ready/).pipe(
      Effect.tap((answer) => Effect.sync(() => assert.equal(answer, "and the change is ready"))),
      (accepted) => attempt("readiness", accepted),
    );
    const declared = yield* requestOf(task.sessionId);
    assert.equal(declared?.commit, commit);
    // Not before the turn has ended.
    yield* settle;
    assert.equal((yield* requestOf(task.sessionId))?.state, "pending");
    yield* assertNeverQueued(task);
    fake.signal("resumed-end", "now");
    yield* landed(task);
    yield* reported(passed("resumed"));
    yield* assertUnreported("resumed");
  }),
  // The command ended after Claude's last words. The turn that reads its report begins only much
  // later: `quick` within the first turn, `settling` between its result and rest, `late` after it.
  ...Object.fromEntries(
    Object.keys(latePaces).map((name) => [
      name,
      Effect.gen(function* () {
        const after = name === "late" || name === "unsaid";
        if (!after) fake.signal(name, "completed");
        const task = yield* after ? leave(name) : delegate(name);
        yield* answers(task, new RegExp(running(name)));
        yield* until(statusOf(task), ({ info }) => info === "waiting-for-background");
        if (after) fake.signal(name, "completed");
        yield* taskReported(name);
        yield* assertUnfinished(task, name);
        assert.equal((yield* statusOf(task)).info, "waiting-for-background");
        yield* resume(task, name, true);
        fake.signal(`${name}-end`, "now");
        yield* landed(task);
        yield* reported(passed(name));
        assert.equal(told(running(name)), 0);
      }),
    ]),
  ),
  // As in the session whose readiness was refused: Claude goes on by itself more than once, and a
  // command reports within the turn that then declares it.
  chained: Effect.gen(function* () {
    const task = yield* leave("chained");
    yield* resume(task, "chained");
    yield* answerOf(task, "more of them are running");
    yield* until(statusOf(task), ({ info }) => info === "waiting-for-background");
    yield* assertUnfinished(task, "chained");
    yield* resume(task, "chainedAgain");
    const answer = yield* answers(task, /Refused: [^"]*|and the change is ready/);
    assert.equal(answer, "and the change is ready");
    const commit = git("-C", task.workingDirectory, "rev-parse", "HEAD");
    assert.equal((yield* requestOf(task.sessionId))?.commit, commit);
    fake.signal("chained-end", "now");
    yield* landed(task);
    yield* reported(passed("chained"));
    yield* assertUnreported("chained");
    assert.equal(told("more of them are running"), 0);
  }),
  // Claude declares the work in one turn of its own, and commits a fix in the next.
  fixed: Effect.gen(function* () {
    const task = yield* leave("fixed");
    yield* resume(task, "fixed");
    yield* answerOf(task, "more of them are running");
    const first = yield* requestOf(task.sessionId);
    assert.equal(first?.commit, git("-C", task.workingDirectory, "rev-parse", "HEAD"));
    yield* assertUnfinished(task, "fixed");
    yield* resume(task, "fixedAgain");
    const answer = yield* answers(task, /Refused: [^"]*|and the change is ready/);
    assert.equal(answer, "and the change is ready");
    const commit = git("-C", task.workingDirectory, "rev-parse", "HEAD");
    assert.notEqual(commit, first?.commit);
    const declared = yield* requestOf(task.sessionId);
    assert.deepEqual([declared?.commit, declared?.state], [commit, "pending"]);
    fake.signal("fixed-end", "now");
    yield* landed(task);
    yield* reported(passed("fixed"));
  }),
  failing: broken("failing", "fail", "API Error: 500"),
  interrupted: broken("interrupted", "interrupt"),
  crashed: broken("crashed", "crash", "Claude Code stopped unexpectedly"),
  // Claude Code's other answers can take forever, and decide nothing here.
  ended: Effect.gen(function* () {
    fake.set({ countsAfter: 600_000 });
    const task = yield* leave("ended");
    fake.set({});
    yield* assertUnfinished(task, "ended");
    fake.signal("ended", "stopped");
    yield* assertFinished(task, "ended");
  }),
  lost: Effect.gen(function* () {
    const head = git("rev-parse", "HEAD");
    const task = yield* leave("lost");
    yield* assertUnfinished(task, "lost");
    assert.equal((yield* requestOf(task.sessionId))?.state, "pending");
    const since = heard.length;
    fake.kill();
    yield* hearsFailure(task, since, "That work is lost");
    yield* assertFinished(task, "lost", true);
    yield* assertWithdrawn(task, head);
  }),
  // A server ends at Claude Code's time limit, and Claude then gets a turn.
  served: Effect.gen(function* () {
    const task = yield* leave("served");
    yield* settle;
    assert.equal((yield* requestOf(task.sessionId))?.state, "pending");
    fake.signal("served", "limit");
    yield* taskReported("served");
    assert.equal((yield* requestOf(task.sessionId))?.state, "pending");
    assert.equal((yield* statusOf(task)).info, "waiting-for-background");
    yield* assertUnfinished(task, "served");
    fake.signal("served-begin", "now");
    fake.signal("served-answer", "now");
    yield* landed(task);
    yield* reported("The change is ready. The served server has ended.");
  }),
  // Nothing tells whether a turn follows. The task fails instead of landing, and says why.
  ...Object.fromEntries(
    Object.entries({ silent: "limit", vanished: "gone" }).map(([name, end]) => [
      name,
      Effect.gen(function* () {
        const head = git("rev-parse", "HEAD");
        const task = yield* leave(name);
        yield* assertUnfinished(task, name);
        assert.equal((yield* requestOf(task.sessionId))?.state, "pending");
        const since = heard.length;
        // A window shows it right there.
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* (yield* CakeSessionRuntimes).acquireSession(task.sessionId);
            fake.signal(name, end);
            yield* answers(task, /can’t tell whether Claude goes on/);
          }),
        );
        yield* assertWithdrawn(task, head);
        yield* hearsFailure(task, since, "Send a message to continue");
        assert.equal(told(running(name)), 0);
        assert.deepEqual(yield* statusOf(task), {
          info: "idle",
          outcome: "failed",
          list: "failed",
        });
        // A message continues it, and it lands once it is declared ready again.
        yield* agentControl.invoke(
          "sessions.send",
          { sessionId: task.sessionId, text: finishTask, resultDelivery: "reply" },
          chat,
        );
        yield* until(requestOf(task.sessionId), (request) => request?.readyToMerge === true);
        yield* landed(task);
      }),
    ]),
  ),
  // The user stops it after its server has ended and before Claude begins to read about that. The
  // turn never comes, also if Claude Code doesn't answer the Stop.
  ...Object.fromEntries(
    Object.entries({ cut: "limit", unheard: "completed" }).map(([name, end]) => [
      name,
      Effect.gen(function* () {
        const head = git("rev-parse", "HEAD");
        const task = yield* leave(name);
        assert.equal((yield* requestOf(task.sessionId))?.state, "pending");
        fake.signal(name, end);
        yield* taskReported(name);
        assert.equal((yield* statusOf(task)).info, "waiting-for-background");
        if (name === "unheard") fake.set({ onInterrupt: "hangs" });
        yield* sessionChats.abort({ sessionId: task.sessionId, stop: { by: "user" } });
        fake.signal(`${name}-begin`, "now");
        fake.signal(`${name}-answer`, "now");
        yield* until(statusOf(task), ({ info }) => info === "idle");
        yield* assertWithdrawn(task, head);
        fake.set({});
        assert.equal((yield* statusOf(task)).outcome, "stopped");
        assert.equal(yield* until(workOf(task), (work) => work === undefined), undefined);
        const { parts } = yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* (yield* CakeSessionRuntimes).acquireSession(task.sessionId);
            return yield* handle.snapshot();
          }),
        );
        assert.doesNotMatch(JSON.stringify(parts), /server has ended|work is lost|unexpectedly/);
        yield* assertUnreported(name);
      }),
    ]),
  ),
  // The user stops it between its turns, as the composer does. No time limit ends its work.
  ...Object.fromEntries(
    ["halted", "dismissed"].map((name) => [
      name,
      Effect.gen(function* () {
        if (name === "dismissed") fake.signal(`${name}-start`, "now");
        const head = git("rev-parse", "HEAD");
        const task = yield* delegate(name);
        yield* until(statusOf(task), ({ info }) => info === "waiting-for-background");
        yield* sessionChats.abort({ sessionId: task.sessionId, stop: { by: "user" } });
        yield* until(statusOf(task), ({ info }) => info === "idle");
        assert.ok(fake.log().some(({ request }) => request?.task_id === backgroundTaskOf[name]));
        assert.equal((yield* statusOf(task)).outcome, "stopped");
        yield* settle;
        assert.equal(yield* until(workOf(task), (work) => work === undefined), undefined);
        assert.notEqual((yield* requestOf(task.sessionId))?.readyToMerge, true);
        assert.equal(git("rev-parse", "HEAD"), head);
        assert.equal(told(running(name)), 0);
      }),
    ]),
  ),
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
    yield* resume(task, "revoked");
    yield* until(requestOf(task.sessionId), (request) => request !== undefined);
    yield* agentControl.invoke("sessions.abort", { sessionId: task.sessionId }, chat);
    const request = yield* until(requestOf(task.sessionId), (found) => found?.state !== "pending");
    assert.equal(request?.state, "canceled", JSON.stringify(request));
    yield* settle;
    assert.equal(git("rev-parse", "HEAD"), before);
    assert.equal((yield* statusOf(task)).info, "idle");
    assert.deepEqual(yield* until(workOf(task), (work) => work === undefined), undefined);
  }),
  // Someone else's message goes out at once, and cancels what was declared before it.
  joined: Effect.gen(function* () {
    const task = yield* leave("joined");
    yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* (yield* CakeSessionRuntimes).acquireSession(task.sessionId);
        // An open window hears that no turn runs any more, but not that one has settled.
        const listening = yield* Deferred.make<void>();
        const heardOf = yield* handle.lifecycle.pipe(
          Stream.tap((event) =>
            event._tag === "Runtime" && !event.streaming
              ? Deferred.succeed(listening, undefined)
              : Effect.void,
          ),
          Stream.dropUntil(({ _tag }) => _tag === "TurnAccepted"),
          Stream.takeUntil(({ _tag }) => _tag === "Runtime" || _tag === "TurnSettled"),
          Stream.runLast,
          Effect.timeout("40 seconds"),
          Effect.forkScoped({ startImmediately: true }),
        );
        // The feed starts with the current state.
        yield* Deferred.await(listening);
        yield* handle.prompt("Hello from the user");
        const last = Option.getOrThrow(yield* Fiber.join(heardOf));
        assert.ok(last._tag === "Runtime" && !last.streaming, JSON.stringify(last));
        assert.deepEqual(last.activeTurnIds, []);
      }),
    );
    yield* answerOf(task, "Echo: Hello from the user");
    yield* assertUnfinished(task, "joined");
    yield* resume(task, "joined");
    fake.signal("joined-end", "now");
    yield* landed(task);
    yield* reported(passed("joined"));
    assert.equal(told(running("joined")), 0);
    assert.ok(!(yield* todoOf(task))?.needsAttention);
  }),
};

/**
 * Project Chat sends a message while the task works, and both settle together after the tests. The
 * readiness is then bound to that message, not to the one that started the task.
 */
const steered = Effect.gen(function* () {
  const before = checked();
  const task = yield* delegate("steered");
  checkedBefore.set(task.sessionId, before);
  yield* answers(task, /Claude's change/);
  yield* agentControl.invoke(
    "sessions.send",
    {
      sessionId: task.sessionId,
      text: "Only so that you know",
      delivery: "steer",
      resultDelivery: "ignore",
    },
    chat,
  );
  yield* answerOf(task, running("steered"));
  yield* assertUnfinished(task, "steered");
  writeFileSync(hold, "");
  yield* resume(task, "steered");
  yield* answers(task, /and the change is ready/);
  const declared = yield* requestOf(task.sessionId);
  assert.notEqual(declared?.id, task.sessionId, "The readiness is bound to the first message");
  fake.signal("steered-end", "now");
  yield* until(Effect.sync(checked), (count) => count > before);
  yield* settle;
  yield* attempt("unasked", assertUnasked(task));
  rmSync(hold);
  yield* landed(task);
  yield* reported(passed("steered"));
});
/** The queue gives work back, and the turn that repairs it leaves its tests running too. */
const returned = Effect.gen(function* () {
  writeFileSync(refuse, "Check failed: please correct the returned task");
  const task = yield* leave("returned");
  yield* resume(task, "returned");
  fake.signal("returned-end", "now");
  yield* answerOf(task, running("returnedAgain"));
  yield* until(statusOf(task), ({ info }) => info === "waiting-for-background");
  rmSync(refuse);
  const [first, before] = [yield* requestOf(task.sessionId), checked()];
  yield* settle;
  // It waits for the tests, instead of taking the end of the turn for a repair that failed.
  assert.deepEqual(yield* requestOf(task.sessionId), first);
  assert.deepEqual([first?.state, first?.readyToMerge], ["landing", false]);
  assert.equal((yield* statusOf(task)).info, "waiting-for-background");
  assert.equal(told("ended without new readiness"), 0);
  yield* resume(task, "returnedAgain");
  const repaired = yield* until(requestOf(task.sessionId), (found) => found?.id !== first?.id);
  yield* settle;
  // Not before that turn has ended.
  assert.equal((yield* requestOf(task.sessionId))?.queuedAt, undefined);
  assert.equal(checked(), before);
  fake.signal("returnedAgain-end", "now");
  yield* landed(task);
  assert.notEqual(repaired?.commit, first?.commit);
  assert.equal(told("ended without new readiness"), 0);
});
/** A session that decides over the queue can't take work whose background commands still run. */
const managed = Effect.gen(function* () {
  // It keeps its own command, so nothing of its own ever joins.
  const keeper = yield* leave("keeper");
  const caller = { sessionId: keeper.sessionId, projectPath: project };
  const decider = yield* mergeManager.deciderOf(caller);
  yield* mergeManager.assign(project, keeper.sessionId);
  const listed = Effect.fn("Test.listed")(function* (task: SessionBinding) {
    const { sessions } = yield* mergeManager.inspect(caller);
    return sessions.find(({ sessionId }) => sessionId === task.sessionId)?.status;
  });
  const start = Effect.fn("Test.start")(function* (task: SessionBinding) {
    const commit = git("-C", task.workingDirectory, "rev-parse", "HEAD");
    return yield* mergeQueueDecisions.startBatch(decider, {
      sessions: [{ sessionId: task.sessionId, commit }],
    });
  });
  const assertRefused = Effect.fn("Test.assertRefused")(function* (task: SessionBinding) {
    const { message } = yield* Effect.flip(start(task));
    assert.match(message, /Nothing started[\s\S]*(not in the queue|has not declared readiness)/);
  });

  // It declared readiness, and its server still runs. Then nothing tells whether Claude goes on.
  fake.set({ silentAboutState: true });
  const doubtful = yield* leave("doubtful");
  fake.set({});
  assert.equal(yield* listed(doubtful), "unsettled");
  yield* assertRefused(doubtful);
  fake.signal("doubtful", "limit");
  yield* until(requestOf(doubtful.sessionId), (request) => request?.state === "canceled");
  assert.equal(yield* listed(doubtful), undefined);
  yield* assertRefused(doubtful);
  yield* assertNeverQueued(doubtful);

  const task = yield* leave("managed");
  yield* assertRefused(task);
  yield* resume(task, "managed");
  yield* until(requestOf(task.sessionId), (request) => request?.readyToMerge === true);
  yield* settle;
  assert.equal(yield* listed(task), "unsettled");
  yield* assertRefused(task);
  yield* assertNeverQueued(task);
  fake.signal("managed-end", "now");
  yield* until(listed(task), (status) => status === "waiting");

  // The session that corrects it leaves its tests running, which is not the end of its turn.
  const first = yield* requestOf(task.sessionId);
  assert.ok(first);
  yield* mergeQueueDecisions.returnWork(decider, {
    sessions: [{ sessionId: task.sessionId, commit: first.commit }],
    note: `${finishTask}, LEAVE THE SLOW TESTS managedAgain`,
  });
  yield* answerOf(task, running("managedAgain"));
  yield* settle;
  assert.equal(yield* listed(task), "returned");
  assert.equal((yield* statusOf(task)).info, "waiting-for-background");
  yield* assertRefused(task);
  yield* resume(task, "managedAgain");
  yield* until(requestOf(task.sessionId), (request) => request?.id !== first.id);
  yield* settle;
  assert.equal(yield* listed(task), "unsettled");
  yield* assertRefused(task);
  fake.signal("managedAgain-end", "now");
  yield* until(listed(task), (status) => status === "waiting");
  // Nothing was checked before the manager chose it, and then exactly that merges.
  assert.equal(checked(), checkedBefore.get(task.sessionId));
  yield* start(task);
  yield* landed(task);
  yield* mergeManager.assign(project, null);
});
const available: Record<
  string,
  (typeof scenarios)[keyof typeof scenarios] | typeof steered | typeof returned | typeof managed
> = { ...scenarios, steered, returned, managed };
/** The scenarios for this backend. `restarted` is the one that outlives a restart of Cake. */
const chosen = (process.env.CAKE_TEST_SCENARIOS ?? "").split(",");
const selected = chosen
  .filter((name) => name !== "restarted")
  .map((name) => {
    const scenario = available[name];
    assert.ok(scenario, `Unknown scenario: ${name}`);
    return [name, scenario] as const;
  });

const restarted = async () => {
  let left: { task: SessionBinding; head: string; since: number } | undefined;
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* ready;
      const head = git("rev-parse", "HEAD");
      const task = yield* leave("restarted");
      yield* attempt(
        "before-restart",
        assertUnfinished(task, "restarted").pipe(
          Effect.andThen(requestOf(task.sessionId)),
          Effect.tap((request) => Effect.sync(() => assert.equal(request?.state, "pending"))),
        ),
      );
      left = { task, head, since: heard.length };
    }).pipe(Effect.scoped, Effect.provide(backend)),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* ready;
      assert.ok(left);
      const { task, head, since } = left;
      yield* attempt(
        "restarted",
        Effect.gen(function* () {
          yield* hearsFailure(task, since, "That work is lost");
          yield* assertFinished(task, "restarted", true);
          yield* assertWithdrawn(task, head);
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(backend)),
  );
};

try {
  if (selected.length)
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* ready;
        for (const [name, scenario] of selected) yield* attempt(name, scenario);
      }).pipe(Effect.scoped, Effect.provide(backend)),
    );
  if (chosen.includes("restarted")) await restarted();
} finally {
  await close();
}
process.exit(0);
