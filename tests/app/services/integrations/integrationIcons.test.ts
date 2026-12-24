import { it } from "@effect/vitest";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Effect, FileSystem, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { expect } from "vitest";
import { IntegrationIcon } from "../../../../src/contracts/integrations/icons";
import type * as sdk from "../../../../src/integration-sdk";
import { IntegrationPluginsRpc } from "../../../../src/ipc/protocol/IntegrationPluginsRpc";
import { RendererConnection } from "../../../../src/ipc/protocol/RendererConnectionMiddleware";
import { integrationPluginsHandlers } from "../../../../src/ipc/server/IntegrationPluginsHandlers";
import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../../../src/services/clients/ClientConnections";
import {
  builtinIntegrations,
  type BuiltinIntegration,
} from "../../../../src/services/integrations/builtin/builtinIntegrations";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../../src/services/integrations/IntegrationRegistry";
import {
  IntegrationPlugins,
  IntegrationPluginsLive,
} from "../../../../src/services/integrations/plugins/IntegrationPlugins";
import { usableIcon } from "../../../../src/services/integrations/plugins/integrationIcons";
import { fakeClientEvents } from "../../../helpers/fakes/clientEvents";
import { fakeRendererRequestCoordinator } from "../../../helpers/fakes/rendererRequestCoordinator";

// The public SDK is standalone, so it repeats this type. Neither may drift from the other.
const fromSdk = (icon: sdk.IntegrationIcon): IntegrationIcon => icon;
const toSdk = (icon: IntegrationIcon): sdk.IntegrationIcon => icon;

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const approve = () => Effect.succeed(true);
const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const png = Buffer.from(pngBytes).toString("base64");
const markup = Buffer.from("<svg onload='alert(1)'/>").toString("base64");

/** Each call is one Cake start over the same saved state. */
const cake = (directory: string, builtins: readonly BuiltinIntegration[] = []) =>
  IntegrationPluginsLive(`${directory}/state`, `${directory}/data`, builtins).pipe(
    Layer.provideMerge(
      Layer.sync(IntegrationRegistry, () =>
        makeIntegrationRegistry({
          id: "pi",
          name: "Pi",
          open: () => Promise.reject(new Error("Not requested")),
        }),
      ),
    ),
  );
const module = (members: string) =>
  `export default { id: "demo", name: "Demo", async open() {}, ${members} };`;
const shown = Effect.fn("shown")(function* (id = "demo") {
  const entry = (yield* (yield* IntegrationPlugins).list()).find((item) => item.id === id);
  return { icon: entry?.icon, chosen: entry?.iconChosen, problem: entry?.iconError };
});

it.effect("an integration's own icon is optional, and an unusable one never stops it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    expect(fromSdk(toSdk("lake"))).toBe("lake");
    for (const [members, icon] of [
      ["", undefined],
      ['icon: "lake"', "lake"],
      // The type comes from the bytes.
      [`icon: { mimeType: "image/gif", data: "${png}" }`, { mimeType: "image/png", data: png }],
      ['icon: "volcano"', "unusable"],
      ['icon: "https://example.com/icon.png"', "unusable"],
      [`icon: "data:image/svg+xml;base64,${markup}"`, "unusable"],
      [`icon: { mimeType: "image/svg+xml", data: "${markup}" }`, "unusable"],
      [`icon: { mimeType: "image/png", data: "${markup}" }`, "unusable"],
      [`icon: { mimeType: "image/png", data: "${png}" + "A".repeat(1_000_000) }`, "unusable"],
      ["icon: null", "unusable"],
      ['get icon() { throw new Error("broken"); }', "unusable"],
    ] as const) {
      const directory = yield* fs.makeTempDirectoryScoped();
      const path = `${directory}/demo.ts`;
      yield* fs.writeFileString(path, module(members));
      yield* Effect.gen(function* () {
        yield* (yield* IntegrationPlugins).install(path, approve);
        const { icon: actual, problem } = yield* shown();
        expect(actual, members).toEqual(icon === "unusable" ? undefined : icon);
        expect(problem?.includes("PNG, JPEG, GIF or WebP") ?? false, members).toBe(
          icon === "unusable",
        );
        // Sessions depend on this alone.
        expect(yield* (yield* IntegrationRegistry).has("demo"), members).toBe(true);
      }).pipe(Effect.provide(cake(directory)));
    }
  }).pipe(Effect.provide(platform)),
);

it.effect("the user's choice wins through restarts, updates and reinstalls until reset", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const path = `${directory}/demo.ts`;
    yield* fs.writeFileString(path, module('icon: "cloud"'));
    yield* Effect.gen(function* () {
      const service = yield* IntegrationPlugins;
      yield* service.install(path, approve);
      expect(yield* shown()).toMatchObject({ icon: "cloud", chosen: undefined });
      yield* service.setIcon("demo", "lake");
      expect(yield* shown()).toMatchObject({ icon: "lake", chosen: true });
    }).pipe(Effect.provide(cake(directory)));

    yield* Effect.gen(function* () {
      const service = yield* IntegrationPlugins;
      expect(yield* shown()).toMatchObject({ icon: "lake", chosen: true });
      yield* fs.writeFileString(path, module('icon: "bolt"'));
      yield* service.update({ id: "demo" }, approve);
      expect(yield* shown()).toMatchObject({ icon: "lake", chosen: true });
      yield* service.remove("demo", approve);
      yield* service.install(path, approve);
      expect(yield* shown()).toMatchObject({ icon: "lake", chosen: true });

      for (const [id, icon] of [
        ["demo", { mimeType: "image/png", data: markup }],
        ["pi", "lake"],
        ["missing", "lake"],
      ] as const)
        yield* Effect.flip(service.setIcon(id, icon));
      expect(yield* shown()).toMatchObject({ icon: "lake", chosen: true });

      yield* service.setIcon("demo", null);
      expect(yield* shown()).toMatchObject({ icon: "bolt", chosen: undefined });
    }).pipe(Effect.provide(cake(directory)));
    expect(yield* shown().pipe(Effect.provide(cake(directory)))).toMatchObject({ icon: "bolt" });
  }).pipe(Effect.provide(platform)),
);

it.effect("damaged saved choices fall back to the integration's own icon, one by one", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const saved = `${directory}/state/integration-icons.json`;
    const builtin = (id: string): BuiltinIntegration => ({
      id,
      name: id,
      description: "",
      icon: "globe",
      load: () => Promise.reject(new Error("Not requested")),
    });
    const start = () => cake(directory, [builtin("cake.a"), builtin("cake.b")]);
    yield* fs.makeDirectory(`${directory}/state`);

    // For example, an icon that a newer Cake added.
    const icons = { "cake.a": "volcano", "cake.b": "leaf", "not.installed": "river" };
    yield* fs.writeFileString(saved, JSON.stringify({ version: 1, icons }));
    yield* Effect.gen(function* () {
      expect(yield* shown("cake.a")).toMatchObject({ icon: "globe", chosen: undefined });
      expect(yield* shown("cake.b")).toMatchObject({ icon: "leaf", chosen: true });
      yield* (yield* IntegrationPlugins).setIcon("cake.b", null);
    }).pipe(Effect.provide(start()));
    expect(JSON.parse(yield* fs.readFileString(saved)).icons).toEqual({
      "cake.a": "volcano",
      "not.installed": "river",
    });

    yield* fs.writeFileString(saved, "{");
    yield* Effect.gen(function* () {
      expect(yield* shown("cake.b")).toMatchObject({ icon: "globe" });
      yield* (yield* IntegrationPlugins).setIcon("cake.b", "leaf");
    }).pipe(Effect.provide(start()));
    expect(yield* shown("cake.b").pipe(Effect.provide(start()))).toMatchObject({ icon: "leaf" });
  }).pipe(Effect.provide(platform)),
);

it.effect(
  "Claude and Antigravity show their own logos while off, so sessions stay recognizable",
  () =>
    Effect.gen(function* () {
      const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      for (const id of ["cake.claude", "cake.antigravity"] as const) {
        const { icon } = yield* shown(id).pipe(
          Effect.provide(cake(directory, builtinIntegrations)),
        );
        if (!(icon instanceof Object)) return expect.fail(`${id}'s logo is an image`);
        // Only bytes that really are an image can be shown.
        expect(usableIcon(icon)).toEqual(icon);
      }
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "choosing from the desktop reads an image file and tells windows only icons changed",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFile(`${directory}/lake.jpg`, pngBytes);
      yield* fs.writeFileString(`${directory}/lake.svg`, "<svg/>");
      const connections = yield* ClientConnections;
      const connectionId = connections.socket();
      const events: object[] = [];
      const handlers = IntegrationPluginsRpc.toLayer(integrationPluginsHandlers).pipe(
        Layer.provide(
          Layer.mergeAll(
            cake(directory, builtinIntegrations),
            Layer.succeed(RendererConnection, { connectionId, correlationId: "icon" }),
            Layer.succeed(ClientConnections, connections),
            fakeClientEvents({ broadcast: (event) => events.push(event) }),
            fakeRendererRequestCoordinator({
              requestUiForConnection: () => Effect.die("An icon needs no confirmation"),
            }),
          ),
        ),
      );
      const client = yield* RpcTest.makeClient(IntegrationPluginsRpc).pipe(
        Effect.provide(handlers),
      );
      const choose = (path: string) =>
        client["integrationPlugins.setIcon"]({ id: "cake.claude", icon: { path } });
      expect((yield* Effect.flip(choose(`${directory}/lake.jpg`))).message).toContain(
        "Cake desktop",
      );
      connections.remoteDesktop(connectionId);
      for (const file of ["lake.svg", "missing.png"])
        expect((yield* Effect.flip(choose(`${directory}/${file}`))).message).toContain(file);
      expect(events).toEqual([]);
      const updated = (yield* choose(`${directory}/lake.jpg`)).find(
        (entry) => entry.id === "cake.claude",
      );
      expect(updated).toMatchObject({
        icon: { mimeType: "image/png", data: png },
        iconChosen: true,
      });
      expect(events).toEqual([{ type: "integration-plugins-changed", iconsOnly: true }]);
    }).pipe(Effect.provide(Layer.merge(platform, ClientConnectionsLive))),
);
