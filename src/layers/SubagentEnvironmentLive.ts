import { Effect, Layer } from "effect";
import { seedWorkerContext } from "../services/pi/subagent-context";
import { CakeChatDurable } from "../services/pi-durable/CakeChatDurable";
import {
  SubagentEnvironment,
  SubagentEnvironmentError,
} from "../services/subagents/SubagentEnvironment";

export interface SubagentEnvironmentLiveOptions {
  readonly homeDirectory: string;
  readonly agentDirectory: string;
  readonly sessionDirectory: string;
}

export const makeSubagentEnvironmentLive = (options: SubagentEnvironmentLiveOptions) =>
  Layer.effect(
    SubagentEnvironment,
    Effect.gen(function* () {
      const durable = yield* CakeChatDurable;
      return SubagentEnvironment.of({
        prepareContextFork: Effect.fn("SubagentEnvironment.prepareContextFork")(
          function* (parentSessionId, entryId) {
            // Keep native messages between the permanent chat and its private worker adapter.
            const context = yield* durable.taskContext(parentSessionId, entryId).pipe(
              Effect.mapError(
                (error) =>
                  new SubagentEnvironmentError({
                    operation: "prepareContextFork",
                    message: error.message,
                  }),
              ),
            );
            return {
              entryId: context.entryId,
              seed: (workingDirectory, sessionId) =>
                seedWorkerContext(options.sessionDirectory, workingDirectory, sessionId, context),
            };
          },
        ),
        location: Effect.fn("SubagentEnvironment.location")((workingDirectory) =>
          Effect.succeed({
            workingDirectory: workingDirectory ?? options.homeDirectory,
            agentDirectory: options.agentDirectory,
            sessionDirectory: options.sessionDirectory,
          }),
        ),
      });
    }),
  );
