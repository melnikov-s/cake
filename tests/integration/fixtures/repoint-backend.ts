import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { BootstrapLive } from "../../../src/main/BootstrapLive";
import { CakeSessionRuntimes } from "../../../src/services/pi/CakeSessionRuntimes";
import { piProjectSessionDirectory } from "../../../src/services/pi/PiPaths";
import {
  readProjectRepointJournal,
  requestProjectRepoint,
} from "../../../src/services/projects/project-repoint-migration";
import { ProjectAccess } from "../../../src/services/projects/ProjectAccess";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import {
  ApplicationStorage,
  makeApplicationStorageLive,
} from "../../../src/services/storage/ApplicationStorage";

/** Records a folder change, then starts the production backend graph once. */
const home = process.env.CAKE_HOME;
assert.ok(home);
const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
const oldPath = join(home, "trees", "feature", "app");
const newPath = join(home, "trees", "root", "app");
await mkdir(oldPath, { recursive: true });
await mkdir(newPath, { recursive: true });
await Effect.runPromise(
  Effect.gen(function* () {
    yield* (yield* ApplicationStorage).save({
      ...defaultApplicationState(),
      projects: [
        {
          path: oldPath,
          name: "App",
          addedAt: "2026-01-01T00:00:00.000Z",
          lastOpenedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
  }).pipe(
    Effect.provide(
      makeApplicationStorageLive(paths.state, paths.prompts).pipe(Layer.provide(BootstrapLive)),
    ),
  ),
);
const directory = piProjectSessionDirectory(oldPath, paths.piSessions).directory;
await mkdir(directory, { recursive: true });
await writeFile(
  join(directory, "2026-01-01T00-00-00-000Z_root-session.jsonl"),
  `${JSON.stringify({ type: "session", version: 3, id: "root-session", timestamp: "2026-01-01T00:00:00.000Z", cwd: oldPath })}\n`,
);
await requestProjectRepoint(paths, { oldPath, newPath });

const runtime = ManagedRuntime.make(
  makeBackendLive({ paths, homeDirectory: home }, () => Layer.empty),
);
try {
  await runtime.runPromise(
    Effect.gen(function* () {
      yield* (yield* BackendRecovery).awaitReady();
      const access = yield* ProjectAccess;
      const sessions = yield* (yield* CakeSessionRuntimes)
        .sessionIds({
          workingDirectory: newPath,
          sessionDirectory: paths.piSessions,
          resolvedSessionDirectory: paths.piResolvedSessions,
        })
        .pipe(Stream.runCollect);
      console.log(
        JSON.stringify({
          marker: "repoint-fixture-result",
          projects: (yield* ApplicationState).snapshot().projects.map((project) => project.path),
          expected: newPath,
          allowed: yield* access.isAllowed(newPath),
          oldAllowed: yield* access.isAllowed(oldPath),
          sessions: [...sessions],
          pending: Boolean(yield* Effect.promise(() => readProjectRepointJournal(paths))),
        }),
      );
    }),
  );
} finally {
  await runtime.dispose();
}
