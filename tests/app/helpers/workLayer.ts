import { Layer } from "effect";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { makeSubagentStorageTestLayer } from "./subagentStorageFixture";

/** What tells which sessions and subagents are at work. None is, unless the runtimes say so. */
export const workLayer = (runtimes: Parameters<typeof fakeCakeSessionRuntimes>[0] = {}) =>
  Layer.mergeAll(
    fakeCakeSessionRuntimes(runtimes),
    fakeRendererRequestCoordinator(),
    SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer())),
  );
