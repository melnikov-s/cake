import { Effect } from "effect";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { resolveDeferredStandalone } from "./projectSessionLifecycle";

/**
 * An earlier Cake ran each message from an open to-do or topic in a session of its own, and hid
 * that session once the user left it. Those are ordinary sessions now, so resolve the hidden ones
 * once. One that still has work, or children of its own, stays in My Sessions.
 */
export const resolveClosedFocusSessions = Effect.fn("ProjectSessions.resolveClosedFocusSessions")(
  function* <E, R>(hasUnfinishedInput: (sessionId: string) => Effect.Effect<boolean, E, R>) {
    const families = yield* SessionFamilyStorage;
    const document = yield* families.state();
    for (const { sessionId, projectPath, focusExited } of document.sessionPurposes ?? []) {
      if (!focusExited) continue;
      yield* Effect.gen(function* () {
        if (!(yield* hasUnfinishedInput(sessionId)))
          yield* resolveDeferredStandalone({ sessionId, workingDirectory: projectPath });
      }).pipe(
        Effect.catch((error) =>
          Effect.logInfo("A closed Focus session stays in My Sessions", { sessionId }, error),
        ),
      );
      yield* families.transitionSubject(sessionId, { focusExited: false });
    }
  },
);
