import { Effect, Layer, Schema, type Scope } from "effect";
import { callToolFromCli } from "../domain/cake-chats/cakeChatTargets";
import { listenForLocalCli } from "./listener";
import { failure, type InstanceInfo } from "./protocol";

type Options = Omit<InstanceInfo, "id" | "pid" | "host">;
type LocalCliServices = Exclude<Effect.Services<ReturnType<typeof callToolFromCli>>, Scope.Scope>;

class LocalCliListenerError extends Schema.TaggedError<LocalCliListenerError>()(
  "LocalCliListenerError",
  { cause: Schema.Defect() },
) {}

const listen = (
  options: Omit<InstanceInfo, "id" | "pid">,
  call: Parameters<typeof listenForLocalCli>[1],
) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => listenForLocalCli(options, call),
      catch: (cause) => new LocalCliListenerError({ cause }),
    }).pipe(Effect.catch((error) => Effect.logWarning("Could not start local Cake CLI", error))),
    (close) =>
      close
        ? Effect.tryPromise({
            try: close,
            catch: (cause) => new LocalCliListenerError({ cause }),
          }).pipe(
            Effect.catch((error) => Effect.logWarning("Could not close local Cake CLI", error)),
          )
        : Effect.void,
  );

export const makeLocalCliLive = (options: Options) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const context = yield* Effect.context<LocalCliServices>();
      const run = Effect.runPromiseWith(context);
      yield* listen({ ...options, host: "local" }, (envelope, signal) =>
        run(
          Effect.scoped(callToolFromCli(envelope)).pipe(
            Effect.catch((error) => Effect.succeed(failure("tool-failed", error.message))),
          ),
          { signal },
        ),
      );
    }),
  );

export const makeRemoteCliDiscoveryLive = (options: Options) =>
  Layer.effectDiscard(
    listen({ ...options, host: "remote" }, async () =>
      failure(
        "remote-instance",
        "This Cake desktop has no local backend. Use the remote host's authenticated controls.",
      ),
    ),
  );
