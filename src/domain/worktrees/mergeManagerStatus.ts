import { Effect } from "effect";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { catalogHandoffs } from "../../services/storage/sessionHandoffChain";
import { findLocation } from "../project-sessions/projectSessionMetadata";
import { resolutionNamespace } from "../project-sessions/projectSessionResolution";

/**
 * Why a session cannot decide what a project merges, or undefined. The user's choice stays when the
 * session closes or hands its work off, so everything that acts on the choice asks this first.
 */
export const managerProblem = Effect.fn("MergeManager.problem")(
  function* (projectPath: string, sessionId: string) {
    const handoff = (yield* catalogHandoffs()).get(sessionId);
    if (handoff && handoff.currentSessionId !== sessionId)
      return "it was handed off to another integration";
    const location = yield* findLocation({ sessionId });
    if (location.projectPath !== projectPath) return "it belongs to another project";
    const configuration = yield* ProjectSessionConfiguration;
    const namespace = yield* resolutionNamespace(sessionId, {
      cwd: location.workingDirectory,
      activeRoot: configuration.sessionDirectory,
      resolvedRoot: configuration.resolvedSessionDirectory,
    });
    if (namespace === undefined) return "it does not exist any more";
    return namespace === "resolved" ? "it is resolved" : undefined;
  },
  Effect.catch((error) =>
    Effect.succeed(
      "missing" in error && error.missing
        ? "it does not exist any more"
        : `Cake could not look it up: ${error.message}`,
    ),
  ),
);
