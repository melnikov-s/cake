import { Effect, Stream } from "effect";
import { isModelUnavailable } from "../../contracts/conversations/model-unavailable";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";

/**
 * Runs `open`, which starts a session and follows it. Without the session's model another attempt
 * can only fail too, so this reports the problem and waits until the models change or something
 * else starts the session, for example the user's choice of another model. Other failures pass
 * through to the caller, which tries again by itself.
 */
export const openWhenModelAvailable = <A, E extends { readonly message: string }, R>(
  sessionId: string,
  open: Stream.Stream<A, E, R>,
  unavailable: (message: string) => A,
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      // Before the first attempt, so that a change during it is not missed.
      const changed = yield* (yield* CakeSessionRuntimes).startChanges(sessionId);
      const attempt = (): Stream.Stream<A, E, R> =>
        open.pipe(
          Stream.catchIf(isModelUnavailable, (error) =>
            Stream.succeed(unavailable(error.message)).pipe(
              Stream.concat(Stream.unwrap(Effect.map(changed, attempt))),
            ),
          ),
        );
      return attempt();
    }),
  );
