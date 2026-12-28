import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { makeBackendLive } from "../../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../../src/config/CakePaths";
import { ApplicationState } from "../../../../src/services/storage/ApplicationState";
import { makeStateOwnershipLive } from "../../../../src/services/storage/StateOwnership";

const temporaryHome = async () => {
  const home = await mkdtemp(join(tmpdir(), "cake-state-ownership-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  return home;
};

it("does not start a second backend on the same CAKE_HOME while the first one runs", async () => {
  const home = await temporaryHome();
  const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
  // Each has its own graph, like a second desktop profile or a standalone backend.
  const start = <A, E>(use: Effect.Effect<A, E, ApplicationState>) =>
    Effect.runPromise(
      use.pipe(
        Effect.provide(
          makeBackendLive(
            { paths, homeDirectory: home, builtinIntegrations: [] },
            () => Layer.empty,
          ),
        ),
        Effect.scoped,
      ),
    );
  await start(
    Effect.promise(async () => {
      const files = await readdir(paths.state);
      await expect(start(ApplicationState)).rejects.toThrow(
        `Another Cake is already using ${paths.state}`,
      );
      expect(await readdir(paths.state)).toEqual(files);
    }),
  );
  // The first one gave it back when it closed.
  await start(ApplicationState);
}, 60_000);

it("is free again after its owner was killed", async () => {
  const home = await temporaryHome();
  const owner = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import { DatabaseSync } from "node:sqlite";
       globalThis.lock = new DatabaseSync(${JSON.stringify(join(home, "owner.sqlite"))});
       lock.exec("PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE");
       console.log("owned");
       setInterval(() => {}, 1000);`,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  onTestFinished(() => void owner.kill("SIGKILL"));
  await once(owner.stdout, "data");
  const own = () =>
    Effect.runPromise(Effect.void.pipe(Effect.provide(makeStateOwnershipLive(home))));
  await expect(own()).rejects.toThrow("Another Cake is already using");
  owner.kill("SIGKILL");
  await once(owner, "exit");
  await own();
  expect(await readdir(home)).toEqual(["owner.sqlite"]);
});
