import { Effect, FiberMap } from "effect";
import type { ArtifactSchedule } from "../../../src/contracts/artifacts/artifact-schedules";
import {
  makeArtifactScheduleRuns,
  runArtifactSchedulePass,
} from "../../../src/domain/automations/artifactSchedules";

/** One pass of the worker, and the end of every handler it started. */
export const settledSchedulePass = Effect.fn("ArtifactScheduleTest.settledPass")(function* <
  A,
  E,
  R,
>(invoke: (schedule: ArtifactSchedule) => Effect.Effect<A, E, R>) {
  const runs = yield* makeArtifactScheduleRuns();
  yield* runArtifactSchedulePass(runs, invoke);
  yield* FiberMap.awaitEmpty(runs);
}, Effect.scoped);
