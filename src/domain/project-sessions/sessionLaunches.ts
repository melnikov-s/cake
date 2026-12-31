import { Cause, Effect, Exit, Option } from "effect";
import {
  encodeCrossSessionMessage,
  type CrossSessionMessageMetadata,
} from "../../contracts/conversations/cross-session-message";
import { ProjectSessionError } from "../../contracts/project-sessions/project-session-data";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { CakeChatComposerPresence } from "../../services/session-catalogs/CakeChatComposerPresence";
import { RuntimeRecoveryStorage } from "../../services/storage/RuntimeRecoveryStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  SessionLaunchStorage,
  type SessionLaunch,
} from "../../services/storage/SessionLaunchStorage";
import { reportMessageId } from "../conversations/reportMessageId";
import * as projectTodos from "../projects/projectTodos";
import { supportsDelivery } from "../session-families/automaticDelivery";
import * as managedWorktrees from "../worktrees/managedWorktrees";
import { launch } from "./projectSessionCreation";

/** Whether the agent of the new session has its prompt, as far as the saved records tell. */
const promptState = Effect.fn("SessionLaunches.promptState")(function* ({
  sessionId,
  model,
}: SessionLaunch) {
  const journal = yield* (yield* RuntimeRecoveryStorage).get(sessionId);
  const binding = yield* (yield* SessionBindingStorage).get(sessionId);
  if (
    journal?.lastCompletedAt !== undefined ||
    journal?.inputs.some(({ turnId }) => turnId === sessionId) ||
    journal?.canceledInputIds?.includes(sessionId) ||
    binding?.pendingTurns?.some(({ turnId }) => turnId === sessionId)
  )
    return "accepted" as const;
  const integration = model.integration ?? "pi";
  if (!binding || integration === "pi") return "absent" as const;
  // Cake saves a prompt before it sends it, but only for an integration that can recover it.
  const registered = yield* (yield* IntegrationRegistry)
    .get(integration)
    .pipe(Effect.catch(() => Effect.succeed(undefined)));
  return registered?.capabilities?.recover ? ("absent" as const) : ("unknown" as const);
});

const discardWorktree = ({ branch, projectPath }: SessionLaunch) =>
  branch ? managedWorktrees.undoCreation(projectPath, branch) : Effect.void;

/** Removes what a launch created. Its agent never had the prompt, so there is no work in it. */
const undo = Effect.fn("SessionLaunches.undo")(function* (saved: SessionLaunch, failure: string) {
  const { sessionId, todoId, projectPath, name } = saved;
  const best = <E, R>(step: string, effect: Effect.Effect<unknown, E, R>) =>
    effect.pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("An unfinished session launch was not undone completely", {
          sessionId,
          step,
          error,
        }).pipe(Effect.as(false)),
      ),
    );
  if (todoId)
    yield* best(
      "to-do",
      Effect.flatMap(
        projectTodos.existingTaskScope(
          projectPath,
          todoId,
          saved.source?.sessionId ?? saved.requester?.sessionId,
        ),
        (scope) =>
          projectTodos.detachAdmission(scope, todoId, { kind: "session", sessionId, title: name }),
      ),
    );
  const { rollbackUnacceptedStart } = yield* CakeSessionRuntimes;
  if (rollbackUnacceptedStart) yield* best("session", rollbackUnacceptedStart(sessionId));
  const removed = yield* best("worktree", discardWorktree(saved));
  const families = yield* SessionFamilyStorage;
  const state = yield* families.state();
  const spawn = state.spawnedSessions.find((item) => item.sessionId === sessionId);
  // The caller hears it from the launch, so the session owes no result.
  if (spawn) {
    const report = { outcome: "failed" as const, text: failure };
    yield* families.recordTurn({
      sessionId,
      senderSessionId: spawn.requester.sessionId,
      turnId: sessionId,
      requestMessageId: sessionId,
      threadId: sessionId,
      reported: false,
      resultDelivery: saved.resultDelivery,
    });
    yield* families.settleTurn(sessionId, "failed", report);
  }
  yield* families.completeNotice(sessionId);
  return removed;
});

/** Gives the caller the result that its interrupted call lost. */
const tell = Effect.fn("SessionLaunches.tell")(function* (
  { sessionId, name, source }: SessionLaunch,
  result: string,
) {
  // A widget has no chat, and an automation run ends with its turn.
  if (!source || source.kind === "widget" || source.kind === "automation-session") return;
  const caller = source.sessionId;
  const messageId = reportMessageId(`launch:${sessionId}`);
  const text = `Cake restarted during your call that starts the session “${name}”, so the call returned no result. ${result}`;
  const crossSession: CrossSessionMessageMetadata = {
    version: 1,
    messageId,
    threadId: sessionId,
    sequence: 1,
    expectsResponse: false,
    resultDelivery: "ignore",
    generatedNotice: true,
    sender: { sessionId, title: name, kind: "project-session" },
  };
  const send = Effect.gen(function* () {
    // Nothing wakes a caller that the user stopped, or that the user is writing to.
    const journal = yield* (yield* RuntimeRecoveryStorage).get(caller);
    if (journal?.state === "stopped" || journal?.state === "blocked") return false;
    const handle = yield* (yield* CakeSessionRuntimes).acquireSession(caller);
    const snapshot = yield* handle.snapshot();
    const busy = snapshot.streaming || (yield* handle.currentTurnIds()).length > 0;
    if (!busy) {
      const presence = yield* Effect.serviceOption(CakeChatComposerPresence);
      if (
        snapshot.queuePaused ||
        (Option.isSome(presence) && (yield* presence.value.holdsInterrupts(caller)))
      )
        return false;
    }
    if (busy && !supportsDelivery(snapshot, "steer")) return false;
    yield* handle.submit({
      turnId: messageId,
      delivery: busy ? "steer" : "prompt",
      text: encodeCrossSessionMessage(text, crossSession),
      attachments: [],
      markdown: false,
    });
    return true;
  }).pipe(
    Effect.scoped,
    Effect.catch((error) =>
      Effect.logWarning("The caller of a session launch is told later", { sessionId, error }).pipe(
        Effect.as(false),
      ),
    ),
  );
  if (yield* send) return;
  yield* (yield* SessionFamilyStorage).deferPassiveNotice({
    id: messageId,
    recipientSessionId: caller,
    text,
    crossSession,
  });
});

const facts = Effect.fn("SessionLaunches.facts")(function* ({ sessionId }: SessionLaunch) {
  const todo = yield* projectTodos.ofSession(sessionId).pipe(Effect.orElseSucceed(() => undefined));
  return `Session: ${sessionId}.${todo ? ` To-do: ${todo.id}.` : ""}`;
});

const fail = Effect.fn("SessionLaunches.fail")(function* (saved: SessionLaunch, failure: string) {
  // Saved first: another restart must not start again what the caller hears is undone.
  yield* (yield* SessionLaunchStorage).update({ ...saved, failure });
  const removed = yield* undo(saved, failure);
  yield* tell(
    saved,
    `Cake could not finish it and undid it, so no session is working on this. ${
      removed ? "" : `Its worktree on branch ${saved.branch} could not be removed. `
    }Start it again if it is still needed. The reason: ${failure}`,
  );
});

const finish = Effect.fn("SessionLaunches.finish")(function* (saved: SessionLaunch) {
  if (saved.failure !== undefined) return yield* fail(saved, saved.failure);
  const { sessionId, projectPath, name, prompt } = saved;
  const uncertain = Effect.flatMap(facts(saved), (known) =>
    tell(
      saved,
      `Cake can't tell whether that session has its prompt, so it did not send it again. Read the session before you send it anything. ${known}`,
    ),
  );
  const prompted = yield* promptState(saved);
  if (prompted === "unknown") return yield* uncertain;
  if (prompted === "absent") {
    const done = yield* Effect.gen(function* () {
      if (!saved.worktreePath) yield* discardWorktree(saved);
      yield* launch(saved);
    }).pipe(Effect.scoped, Effect.exit);
    if (Exit.isFailure(done)) {
      if (Cause.hasInterrupts(done.cause)) return yield* Effect.interrupt;
      const error = Cause.squash(done.cause);
      if (error instanceof ProjectSessionError && error.acceptanceUnknown) return yield* uncertain;
      // A launch notes its steps, such as the worktree that this attempt made.
      const latest = (yield* (yield* SessionLaunchStorage).interrupted()).find(
        (item) => item.sessionId === sessionId,
      );
      return yield* fail(latest ?? saved, error instanceof Error ? error.message : String(error));
    }
  } else {
    // Only the to-do comes after the prompt.
    yield* projectTodos.ensureAdmittedSession(projectPath, sessionId, name, prompt);
  }
  yield* tell(
    saved,
    `Cake finished it after the restart: the session has its prompt. Don't start it again. ${yield* facts(saved)}`,
  );
});

/** Finishes the launches that Cake closed in, or undoes them, and tells their callers. */
export const resume = Effect.fn("SessionLaunches.resume")(function* () {
  const storage = yield* SessionLaunchStorage;
  yield* Effect.forEach(
    yield* storage.interrupted(),
    (saved) => {
      const { sessionId } = saved;
      return Effect.logInfo("Finishing an interrupted session launch", { sessionId }).pipe(
        Effect.andThen(finish(saved)),
        Effect.andThen(storage.remove(sessionId)),
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterrupts(cause),
          (cause) =>
            Effect.logError("An interrupted session launch waits for the next start", cause).pipe(
              Effect.annotateLogs({ sessionId }),
            ),
        ),
      );
    },
    { concurrency: 4, discard: true },
  );
});
