import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { expect, vi } from "vitest";
import { makeBackendLoggingLive } from "../../../../src/services/diagnostics/BackendLoggingLive";
import { CakeSessionRuntimes } from "../../../../src/services/integrations/CakeSessionRuntimes";
import { makeCakeSessionRuntimesLive } from "../../../../src/services/pi/CakeSessionRuntimes";
import { makePiIntegration } from "../../../../src/services/pi/integration";
import { PiModels } from "../../../../src/services/pi/PiModels";
import { TurnDetachedError } from "../../../../src/services/pi/runtime/RuntimeTurnCompletion";
import { cakeWorkspaceSessionDirectory } from "../../../../src/services/pi/runtime/session-discovery";
import { ProjectSessionConfiguration } from "../../../../src/services/project-sessions/ProjectSessionConfiguration";
import {
  fakeRuntime,
  makeRuntimeRecoveryStorageTestLayer,
  options,
} from "../../helpers/piRuntimeFixture";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);

it.live("what Pi's integration logs reaches Cake's log, without the text of its errors", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const workingDirectory = join(root, "project");
    const sessionDirectory = join(root, "sessions");
    const transcripts = cakeWorkspaceSessionDirectory(workingDirectory, sessionDirectory);
    yield* Effect.promise(async () => {
      await mkdir(transcripts, { recursive: true });
      await writeFile(
        join(transcripts, "1970-01-01T00-00-00-000Z_broken.jsonl"),
        "PRIVATE transcript\n",
      );
    });
    const native = makeCakeSessionRuntimesLive(async (runtime) => ({
      ...fakeRuntime(runtime, () => undefined),
      prompt: () => Promise.reject(new TurnDetachedError()),
    })).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer()));

    yield* Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const pi = yield* makePiIntegration(yield* CakeSessionRuntimes);
      // From here on only promise code calls Pi, as Cake's integration sessions do.
      yield* Effect.promise(async () => {
        await pi.models.catalog();
        for await (const _ of pi.history.discover!(workingDirectory)) void _;
        const session = await pi
          .forSession(
            {
              ...options(),
              onTurnActivityChanged: Effect.die(new TypeError("PRIVATE prompt sk-secret")),
            },
            scope,
          )
          .open({
            integrationId: "pi",
            sessionId: "session-1",
            nativeRef: "session-1",
            workingDirectory: "/project",
            host: { resources: async () => ({ instructions: "" }) },
            emit: () => {},
          });
        await session.submit({ turnId: "turn-1", delivery: "prompt", text: "PRIVATE prompt" });
        const events = async () =>
          (await readFile(join(root, "logs", "desktop.log"), "utf8"))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
            .filter((record) => record.level === "WARN");
        await vi.waitFor(
          async () =>
            expect((await events()).map((record) => record.event).sort()).toEqual([
              "Could not announce accepted turn activity",
              "Models were read",
              "Runtime closed before its accepted input settled",
              "Skipping unreadable Pi session file",
            ]),
          { timeout: 5_000 },
        );
        const records = await events();
        const errorOf = (event: string) => records.find((record) => record.event === event).error;
        expect(errorOf("Could not announce accepted turn activity").type).toBe("TypeError");
        expect(errorOf("Skipping unreadable Pi session file").type).toBe("SessionTitleError");
        expect(JSON.stringify(records)).not.toMatch(/PRIVATE|sk-secret/);
        // None of it happened while the integration was made.
        expect(records.map((record) => record.operation)).not.toContain("PiIntegration.make");
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          native,
          Layer.mock(PiModels, {
            list: () => Effect.logWarning("Models were read").pipe(Effect.as([])),
            defaults: () => Effect.succeed(undefined),
          }),
          Layer.succeed(ProjectSessionConfiguration, {
            agentDirectory: join(root, "agent"),
            sessionDirectory,
            resolvedSessionDirectory: join(root, "resolved"),
          }),
        ).pipe(
          Layer.provideMerge(
            makeBackendLoggingLive(join(root, "logs"), "desktop", { console: { warn: () => {} } }),
          ),
        ),
      ),
    );
  }).pipe(Effect.provide(platform)),
);
