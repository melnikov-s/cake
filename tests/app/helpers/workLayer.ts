import { Effect, Layer } from "effect";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";
import { makeSubagentStorageTestLayer } from "./subagentStorageFixture";

/** What tells which sessions and subagents are at work. None is, unless the runtimes say so. */
export const workLayer = (runtimes: Parameters<typeof fakeCakeSessionRuntimes>[0] = {}) =>
  Layer.mergeAll(
    fakeCakeSessionRuntimes(runtimes),
    fakeRendererRequestCoordinator(),
    SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer())),
  );

/** Where Cake looks up the sessions that a to-do links. */
export const linkedSessionLayer = (...active: readonly string[]) =>
  Layer.mergeAll(
    fakeManagedWorktrees(),
    fakeSessionFamilyStorage(),
    fakeSessionArchiveStorage({
      locate: (id) => Effect.succeed(active.includes(id) ? ("active" as const) : undefined),
    }),
    Layer.succeed(ProjectSessionConfiguration, {
      sessionDirectory: "/sessions",
      resolvedSessionDirectory: "/resolved",
      agentDirectory: "/agent",
    }),
  );
