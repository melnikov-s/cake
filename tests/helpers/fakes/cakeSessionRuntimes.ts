import { Effect, Layer, Stream } from "effect";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { unstubbed } from "./unstubbed";

type Service = CakeSessionRuntimes["Service"];

/** No sessions and no live runtimes. Acquiring or inspecting a session is unstubbed. */
const neutralCakeSessionRuntimes = (): Omit<Service, "sessionIdsAt"> => ({
  sessionIds: () => Stream.empty,
  catalog: () => Stream.empty,
  catalogSnapshot: (query) =>
    Effect.succeed({
      directory: query.sessionDirectory,
      workingDirectory: query.workingDirectory,
      shared: false,
      find: () => undefined,
    }),
  catalogEntry: () => Effect.succeed(undefined),
  hasTranscript: () => Effect.succeed(false),
  firstTurnEvidence: () => Effect.succeed("unsubmitted"),
  inspect: () => unstubbed("CakeSessionRuntimes.inspect"),
  contextMetadata: () => Effect.succeed(undefined),
  acquire: () => unstubbed("CakeSessionRuntimes.acquire"),
  acquireCurrent: () => unstubbed("CakeSessionRuntimes.acquireCurrent"),
  acquireSession: () => unstubbed("CakeSessionRuntimes.acquireSession"),
  hasCurrent: () => Effect.succeed(false),
  currentStatus: () => Effect.succeed(undefined),
  prepareResolution: () => unstubbed("CakeSessionRuntimes.prepareResolution"),
  liveSessions: () => Effect.succeed([]),
  liveSessionChanges: () => Stream.succeed(undefined),
  activeWorkingDirectories: () => Effect.succeed([]),
  currentModifiedAt: () => Effect.succeed(undefined),
  currentTurnIds: () => Effect.succeed([]),
  executingTurnIds: () => Effect.succeed([]),
  turnSettlement: () => Effect.succeed("unknown" as const),
  forgetRecovery: () => Effect.void,
  refreshModels: () => Effect.void,
  reloadWorkingDirectory: () => Effect.void,
  reloadAll: () => Effect.void,
  reloadCakeChatContext: () => Effect.void,
  durableArtifactReferences: () => Effect.succeed({ sessionIds: [], lineageIds: [] }),
});

export const fakeCakeSessionRuntimes = (overrides: Partial<Service> = {}) => {
  const service = { ...neutralCakeSessionRuntimes(), ...overrides };
  return Layer.succeed(
    CakeSessionRuntimes,
    CakeSessionRuntimes.of({
      sessionIdsAt: (locations) =>
        Effect.forEach(locations, (location) => Stream.runCollect(service.sessionIds(location))),
      ...service,
    }),
  );
};
