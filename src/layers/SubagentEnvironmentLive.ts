import { Effect, Layer } from "effect";
import { SubagentEnvironment } from "../services/subagents/SubagentEnvironment";

export interface SubagentEnvironmentLiveOptions {
  readonly homeDirectory: string;
  readonly agentDirectory: string;
  readonly sessionDirectory: string;
}

export const makeSubagentEnvironmentLive = (options: SubagentEnvironmentLiveOptions) =>
  Layer.succeed(
    SubagentEnvironment,
    SubagentEnvironment.of({
      location: Effect.fn("SubagentEnvironment.location")((workingDirectory) =>
        Effect.succeed({
          workingDirectory: workingDirectory ?? options.homeDirectory,
          agentDirectory: options.agentDirectory,
          sessionDirectory: options.sessionDirectory,
        }),
      ),
    }),
  );
