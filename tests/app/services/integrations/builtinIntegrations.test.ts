import { it } from "@effect/vitest";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Effect, Fiber, FileSystem, Layer, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { expect } from "vitest";
import { listIntegrationModels } from "../../../../src/domain/model-preferences/integration-models";
import { requireLaunchModel } from "../../../../src/domain/model-presets/launch-model";
import type { CakeIntegration, IntegrationHistory } from "../../../../src/integration-sdk";
import { IntegrationPluginsRpc } from "../../../../src/ipc/protocol/IntegrationPluginsRpc";
import { RendererConnection } from "../../../../src/ipc/protocol/RendererConnectionMiddleware";
import { integrationPluginsHandlers } from "../../../../src/ipc/server/IntegrationPluginsHandlers";
import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../../../src/services/clients/ClientConnections";
import type { BuiltinIntegration } from "../../../../src/services/integrations/builtin/builtinIntegrations";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../../src/services/integrations/IntegrationRegistry";
import {
  IntegrationPlugins,
  IntegrationPluginsLive,
} from "../../../../src/services/integrations/plugins/IntegrationPlugins";
import { fakeClientEvents } from "../../../helpers/fakes/clientEvents";
import { fakeRendererRequestCoordinator } from "../../../helpers/fakes/rendererRequestCoordinator";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const id = "cake.fixture";
const approve = () => Effect.succeed(true);
const decline = () => Effect.succeed(false);
const unasked = () => Effect.die("Nothing would close, so nothing should be asked");
const open = async () => {
  throw new Error("Not requested");
};
const pi: CakeIntegration = { id: "pi", name: "Pi", open };

/** Each call is one Cake start: a new registry over the same saved state. */
const cake = (directory: string, builtins: readonly BuiltinIntegration[]) =>
  IntegrationPluginsLive(`${directory}/state`, `${directory}/data`, builtins).pipe(
    Layer.provideMerge(Layer.sync(IntegrationRegistry, () => makeIntegrationRegistry(pi))),
  );

/** Records every way a built-in's code can run. */
function fixture(calls: string[], overrides: Partial<CakeIntegration> = {}): BuiltinIntegration {
  let instances = 0;
  return {
    id,
    name: "Fixture",
    description: "Test only",
    load: async () => {
      calls.push("load");
      return {
        default: () => {
          const instance = ++instances;
          return {
            id,
            name: "Name inside the adapter",
            capabilities: { steer: true },
            open,
            async initialize({ dataDir }) {
              calls.push(`initialize ${instance} ${dataDir}`);
            },
            models: {
              async catalog() {
                calls.push(`catalog ${instance}`);
                return { providers: [], models: [{ provider: "fixture", id: "m", name: "Model" }] };
              },
            },
            async dispose() {
              calls.push(`dispose ${instance}`);
            },
            ...overrides,
          };
        },
      };
    },
  };
}
const entry = Effect.gen(function* () {
  const entries = yield* (yield* IntegrationPlugins).list();
  return entries.find((candidate) => candidate.id === id);
});
const off = { id, name: "Fixture", description: "Test only", builtin: true, enabled: false };

it.effect(
  "lists a built-in as off, runs none of its code until turned on, and keeps the choice across restarts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const calls: string[] = [];
      const start = () => cake(directory, [fixture(calls)]);
      const dataDir = `${directory}/data/${id}`;

      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        const registry = yield* IntegrationRegistry;
        expect(yield* service.list()).toEqual([{ id: "pi", name: "Pi", builtin: true }, off]);
        expect(yield* listIntegrationModels()).toEqual([]);
        expect((yield* Effect.flip(registry.get(id))).message).toBe(
          "Fixture is turned off. Turn it on in Settings → Integrations to use it.",
        );
        // Turning off something that is off is not a change.
        yield* service.setEnabled({ id, enabled: false }, unasked, () => calls.push("changed"));
        expect(calls).toEqual([]);
        expect(yield* fs.exists(`${directory}/data`)).toBe(false);
        expect(yield* fs.exists(`${directory}/state`)).toBe(false);

        yield* service.setEnabled({ id, enabled: true }, unasked, () => calls.push("changed"));
        expect(calls).toEqual(["load", `initialize 1 ${dataDir}`, "changed"]);
        expect(((yield* fs.stat(dataDir)).mode & 0o777).toString(8)).toBe("700");
        expect(yield* entry).toEqual({ ...off, enabled: true, capabilities: { steer: true } });
        expect((yield* registry.get(id)).name).toBe("Fixture");
        expect((yield* listIntegrationModels()).map((model) => model.name)).toEqual(["Model"]);
        yield* fs.writeFileString(`${dataDir}/native-history`, "kept");
      }).pipe(Effect.provide(start()));

      calls.length = 0;
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        const registry = yield* IntegrationRegistry;
        // On start it is ready, but nothing connects or reads a catalog.
        expect(calls).toEqual(["load", `initialize 1 ${dataDir}`]);
        expect((yield* entry)?.enabled).toBe(true);
        yield* service.setEnabled({ id, enabled: false }, unasked);
        expect(calls.slice(2)).toEqual(["dispose 1"]);
        expect(yield* entry).toEqual(off);
        expect(yield* registry.has(id)).toBe(false);
        expect(yield* listIntegrationModels()).toEqual([]);
        // Node caches the module, so turning it back on must not revive the disposed instance.
        yield* service.setEnabled({ id, enabled: true }, unasked);
        expect(calls.slice(3)).toEqual(["load", `initialize 2 ${dataDir}`]);
        yield* service.setEnabled({ id, enabled: false }, unasked);
      }).pipe(Effect.provide(start()));

      calls.length = 0;
      expect(yield* entry.pipe(Effect.provide(start()))).toEqual(off);
      expect(calls).toEqual([]);
      expect(yield* fs.readFileString(`${dataDir}/native-history`)).toBe("kept");
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "reads saved sessions while it is off, without loading it, and says when it can run",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const calls: string[] = [];
      const saved = (from: string): IntegrationHistory => ({
        inspect: async () => ({
          messages: [{ id: "1", role: "user", text: from }],
          streaming: false,
        }),
      });
      const readable: BuiltinIntegration = {
        ...fixture(calls, { history: saved("running") }),
        readHistory: async (dataDir) => saved(dataDir),
      };
      const read = Effect.gen(function* () {
        const { history } = yield* (yield* IntegrationRegistry).reader(id);
        const snapshot = yield* Effect.promise(async () =>
          history?.inspect({ sessionId: "s", integrationId: id, nativeRef: "s" }, "/project"),
        );
        return snapshot?.messages[0]?.text;
      });
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        const registry = yield* IntegrationRegistry;
        expect(yield* entry).toEqual({ ...off, readable: true });
        expect(yield* read).toBe(`${directory}/data/${id}`);
        expect(calls).toEqual([]);
        const states: boolean[] = [];
        const watching = yield* registry.availability(id).pipe(
          Stream.take(3),
          Stream.runForEach((runs) => Effect.sync(() => states.push(runs))),
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* service.setEnabled({ id, enabled: true }, unasked);
        expect(yield* read).toBe("running");
        yield* service.setEnabled({ id, enabled: false }, unasked);
        yield* Fiber.join(watching);
        expect(states).toEqual([false, true, false]);
        expect(yield* read).toBe(`${directory}/data/${id}`);
      }).pipe(Effect.provide(cake(directory, [readable])));

      // An integration that cannot start is as readable as one that is off.
      yield* Effect.gen(function* () {
        yield* (yield* IntegrationPlugins).setEnabled({ id, enabled: true }, unasked);
      }).pipe(Effect.provide(cake(directory, [readable])));
      const load = async () => {
        throw new Error("Agent not found");
      };
      expect(yield* read.pipe(Effect.provide(cake(directory, [{ ...readable, load }])))).toBe(
        `${directory}/data/${id}`,
      );
      // Others still say why they are unavailable.
      expect(
        (yield* Effect.flip(read.pipe(Effect.provide(cake(directory, [{ ...fixture([]), load }])))))
          .message,
      ).toContain("could not start");
    }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.effect("keeps the choice when an app update changes the catalogue", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const calls: string[] = [];
    const other: BuiltinIntegration = { ...fixture([]), id: "cake.other", name: "Other" };
    const choose = (chosen: string, enabled: boolean) =>
      Effect.flatMap(IntegrationPlugins, (service) =>
        service.setEnabled({ id: chosen, enabled }, unasked),
      );
    yield* choose(id, true).pipe(Effect.provide(cake(directory, [fixture(calls)])));
    // A version without it neither runs it nor forgets it, even while saving another choice.
    const without: BuiltinIntegration = {
      ...other,
      load: async () => ({ default: () => ({ id: other.id, name: other.name, open }) }),
    };
    yield* Effect.gen(function* () {
      yield* choose(other.id, true);
      expect(yield* entry).toBeUndefined();
    }).pipe(Effect.provide(cake(directory, [without])));
    calls.length = 0;
    expect(
      (yield* entry.pipe(Effect.provide(cake(directory, [without, fixture(calls)]))))?.enabled,
    ).toBe(true);
    expect(calls[0]).toBe("load");
  }).pipe(Effect.provide(platform)),
);

it.effect(
  "asks before closing open sessions and reports a failed shutdown without undoing it",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const definition = fixture([], {
        async dispose() {
          throw new Error("still busy");
        },
      });
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        const registry = yield* IntegrationRegistry;
        const closed: string[] = [];
        yield* registry.attachSessions({
          count: (integration) => (integration === id ? 2 : 0),
          close: (integration) => Effect.sync(() => closed.push(integration)),
        });
        yield* service.setEnabled({ id, enabled: true }, unasked);
        const declined = yield* Effect.flip(
          service.setEnabled({ id, enabled: false }, (title, message) => {
            expect(title).toBe("Turn off Fixture?");
            expect(message).toContain("2 open sessions will close");
            expect(message).toContain("keeps the sessions and their history");
            return decline();
          }),
        );
        expect(declined.message).toBe("Fixture was left on.");
        expect(closed).toEqual([]);
        expect((yield* entry)?.enabled).toBe(true);

        let changes = 0;
        const failed = yield* Effect.flip(
          service.setEnabled({ id, enabled: false }, approve, () => changes++),
        );
        expect(failed.message).toContain("still busy");
        expect(closed).toEqual([id]);
        expect(changes).toBe(1);
        expect(yield* entry).toEqual(off);
      }).pipe(Effect.provide(cake(directory, [definition])), Effect.scoped);
      expect(yield* entry.pipe(Effect.provide(cake(directory, [definition])))).toEqual(off);
    }).pipe(Effect.provide(platform)),
);

it.effect.each([
  { name: "fails to load", message: "no module", load: () => Promise.reject(Error("no module")) },
  {
    name: "exports another ID",
    message: "Expected integration cake.fixture, got other",
    load: async () => ({ default: () => ({ id: "other", name: "Other", open }) }),
  },
  {
    name: "cannot initialize",
    message: "no disk",
    load: async () => ({
      default: () => ({
        id,
        name: "Fixture",
        open,
        initialize: async () => {
          throw new Error("no disk");
        },
      }),
    }),
  },
])("a built-in that $name stays off, and never blocks a later start", ({ load, message }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const broken: BuiltinIntegration = { ...fixture([]), load };
    yield* Effect.gen(function* () {
      const service = yield* IntegrationPlugins;
      const failed = yield* Effect.flip(service.setEnabled({ id, enabled: true }, unasked));
      expect(failed.message).toContain(message);
      expect(yield* entry).toEqual(off);
    }).pipe(Effect.provide(cake(directory, [broken])));
    // It worked when it was turned on; an update broke it.
    yield* Effect.flatMap(IntegrationPlugins, (service) =>
      service.setEnabled({ id, enabled: true }, unasked),
    ).pipe(Effect.provide(cake(directory, [fixture([])])));
    yield* Effect.gen(function* () {
      const service = yield* IntegrationPlugins;
      const registry = yield* IntegrationRegistry;
      const listed = yield* entry;
      expect(listed).toMatchObject({ enabled: true });
      expect(listed?.error).toContain(message);
      expect((yield* Effect.flip(registry.get(id))).message).toContain("Fixture could not start");
      expect((yield* registry.list()).map((integration) => integration.id)).toEqual(["pi"]);
      yield* service.setEnabled({ id, enabled: false }, unasked);
      expect(yield* entry).toEqual(off);
    }).pipe(Effect.provide(cake(directory, [broken])));
  }).pipe(Effect.provide(platform)),
);

it.effect("treats unreadable choices as off, says so, and recovers on the next choice", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const calls: string[] = [];
    yield* fs.makeDirectory(`${directory}/state`);
    yield* fs.writeFileString(`${directory}/state/builtin-integrations.json`, "{");
    yield* Effect.gen(function* () {
      const listed = yield* entry;
      expect(listed?.enabled).toBe(false);
      expect(listed?.error).toContain("builtin-integrations.json");
      expect(calls).toEqual([]);
      yield* (yield* IntegrationPlugins).setEnabled({ id, enabled: true }, unasked);
    }).pipe(Effect.provide(cake(directory, [fixture(calls)])));
    const restarted = yield* entry.pipe(Effect.provide(cake(directory, [fixture(calls)])));
    expect(restarted).toMatchObject({ enabled: true });
    expect(restarted?.error).toBeUndefined();
  }).pipe(Effect.provide(platform)),
);

it.effect(
  "an integration the user already installed keeps its ID; a new install cannot take one",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const calls: string[] = [];
      const path = `${directory}/mine.ts`;
      yield* fs.writeFileString(
        path,
        `export default { id: "${id}", name: "Mine", async open() { throw Error("no"); } };`,
      );
      // Installed before Cake shipped a built-in with this ID.
      yield* Effect.flatMap(IntegrationPlugins, (service) => service.install(path, approve)).pipe(
        Effect.provide(cake(directory, [])),
      );
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        const registry = yield* IntegrationRegistry;
        expect((yield* service.list()).slice(1)).toEqual([
          { id, name: "Mine", builtin: false, path, replacesBuiltin: "Fixture" },
        ]);
        expect((yield* registry.get(id)).name).toBe("Mine");
        const refused = yield* Effect.flip(service.setEnabled({ id, enabled: true }, unasked));
        expect(refused.message).toContain("already uses the ID cake.fixture");
        yield* registry.attachSessions({ count: () => 1, close: () => Effect.void });
        yield* Effect.flip(service.setEnabled({ id, enabled: false }, unasked));
        yield* service.update({ id }, approve);
        expect((yield* registry.get(id)).name).toBe("Mine");
        expect(calls).toEqual([]);

        yield* service.remove(id, approve);
        expect((yield* service.list()).slice(1)).toEqual([off]);
        expect((yield* Effect.flip(registry.get(id))).message).toContain("turned off");
        const taken = yield* Effect.flip(service.install(path, approve));
        expect(taken.message).toContain("built into Cake");
        expect(yield* fs.readDirectory(`${directory}/state/integration-approvals`)).toEqual([]);
        yield* service.setEnabled({ id, enabled: true }, unasked);
        expect((yield* registry.get(id)).name).toBe("Fixture");
        // Built-ins are switched, never removed or updated from a file.
        yield* Effect.flip(service.remove(id, approve));
        yield* Effect.flip(service.update({ id, path }, approve));
        yield* Effect.flip(service.setEnabled({ id: "pi", enabled: false }, approve));
      }).pipe(Effect.provide(cake(directory, [fixture(calls)])));
    }).pipe(Effect.provide(platform)),
);

it.effect("a default on a built-in launches only while it is on, and otherwise says why", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const preset = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Everyday",
      integration: id,
      provider: "fixture",
      modelId: "m",
      thinkingLevel: "off" as const,
      fastMode: false,
    };
    const launch = (modelId = "m") =>
      requireLaunchModel(
        { ...preset, modelId, preset: { id: preset.id } },
        { presets: [preset], defaultPresetId: preset.id },
      );
    const setEnabled = (enabled: boolean) =>
      Effect.flatMap(IntegrationPlugins, (service) => service.setEnabled({ id, enabled }, unasked));
    yield* Effect.gen(function* () {
      expect((yield* Effect.flip(launch())).message).toBe(
        "Fixture is turned off. Turn it on in Settings → Integrations to use it. The default preset “Everyday” needs it. Cake did not switch to another model. To start without it, choose another model.",
      );
      yield* setEnabled(true);
    }).pipe(Effect.provide(cake(directory, [fixture([])])));
    yield* Effect.gen(function* () {
      expect((yield* launch()).integration).toBe(id);
      expect((yield* Effect.flip(launch("dropped"))).message).toMatch(
        /can’t use fixture\/dropped from the default preset “Everyday”: Unknown model/,
      );
    }).pipe(Effect.provide(cake(directory, [fixture([])])));
    const broken = {
      ...fixture([]),
      load: async () => {
        throw new Error("Agent not found");
      },
    };
    yield* Effect.gen(function* () {
      const { message } = yield* Effect.flip(launch());
      expect(message).toMatch(/^Fixture could not start: .*Agent not found/);
      expect(message).toContain("Cake did not switch to another model.");
    }).pipe(Effect.provide(cake(directory, [broken])));
  }).pipe(Effect.provide(platform)),
);

it.effect("switches through the initiating desktop and refreshes every window", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const connections = yield* ClientConnections;
    const connectionId = connections.socket();
    const events: string[] = [];
    const handlers = IntegrationPluginsRpc.toLayer(integrationPluginsHandlers).pipe(
      Layer.provide(
        Layer.mergeAll(
          cake(directory, [fixture([])]),
          Layer.succeed(RendererConnection, { connectionId, correlationId: "switch" }),
          Layer.succeed(ClientConnections, connections),
          fakeClientEvents({ broadcast: (event) => events.push(event.type) }),
          fakeRendererRequestCoordinator({
            requestUiForConnection: () => Effect.die("Nothing would close"),
          }),
        ),
      ),
    );
    const client = yield* RpcTest.makeClient(IntegrationPluginsRpc).pipe(Effect.provide(handlers));
    const choose = (enabled: boolean) => client["integrationPlugins.setEnabled"]({ id, enabled });
    expect((yield* Effect.flip(choose(true))).message).toContain("Cake desktop");
    connections.remoteDesktop(connectionId);
    expect((yield* choose(true)).at(-1)?.enabled).toBe(true);
    expect((yield* choose(false)).at(-1)).toEqual(off);
    expect(events).toEqual(["integration-plugins-changed", "integration-plugins-changed"]);
  }).pipe(Effect.provide(Layer.merge(platform, ClientConnectionsLive))),
);
