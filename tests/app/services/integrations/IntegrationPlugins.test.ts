import { it } from "@effect/vitest";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { createHash } from "node:crypto";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { RpcTest } from "effect/rpc";
import { expect } from "vitest";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../../src/services/integrations/IntegrationRegistry";
import {
  IntegrationPlugins,
  IntegrationPluginsLive,
} from "../../../../src/services/integrations/plugins/IntegrationPlugins";
import { IntegrationPluginsList } from "../../../../src/contracts/integrations/plugins";
import { IntegrationPluginsRpc } from "../../../../src/ipc/protocol/IntegrationPluginsRpc";
import { RendererConnection } from "../../../../src/ipc/protocol/RendererConnectionMiddleware";
import { integrationPluginsHandlers } from "../../../../src/ipc/server/IntegrationPluginsHandlers";
import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../../../src/services/clients/ClientConnections";
import { fakeClientEvents } from "../../../helpers/fakes/clientEvents";
import { fakeRendererRequestCoordinator } from "../../../helpers/fakes/rendererRequestCoordinator";
import { AgentSettingsInvocation } from "../../../../src/contracts/application/agent-settings-schema";
import { isBackendAgentSetting } from "../../../../src/contracts/application/agent-settings-tools";
import { assertWidgetCommand } from "../../../../src/contracts/widgets/widget-attachment";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const approve = () => Effect.succeed(true);
const decline = () => Effect.succeed(false);
const plugins = (directory: string) =>
  // Built-in integrations have their own tests.
  IntegrationPluginsLive(directory, `${directory}/integration-data`, []).pipe(
    Layer.provideMerge(
      Layer.sync(IntegrationRegistry, () =>
        makeIntegrationRegistry({
          id: "pi",
          name: "Pi",
          open: async () => {
            throw new Error("Unexpected Pi fallback");
          },
        }),
      ),
    ),
  );
const fixture = (log: string, name = "Demo") => `
  import type { CakeIntegration } from "cake/integration-sdk";
  import { appendFileSync } from "node:fs";
  const record = (operation: string) => appendFileSync(${JSON.stringify(log)}, operation + "\\n");
  record("import");
  export default {
    id: "demo", name: ${JSON.stringify(name)}, capabilities: { steer: true },
    models: { async catalog() { record("catalog"); return { models: [], providers: [] }; } },
    async open() { record("open"); throw Error("not requested"); },
    async dispose() { record("dispose"); },
  } satisfies CakeIntegration;
`;

it.effect(
  "evaluates only approved bytes, registers on restart without open/catalog, and reloads after removal",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const path = `${directory}/demo.ts`;
      const log = `${directory}/calls`;
      yield* fs.writeFileString(path, fixture(log));
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        yield* Effect.flip(service.install(path, decline));
        expect(yield* fs.exists(log)).toBe(false);
        yield* service.install(path, (title, message) => {
          expect(title).toBe("Install integration?");
          expect(message).toContain(path);
          expect(message).toContain("credentials");
          return fs
            .writeFileString(path, fixture(log, "Changed"))
            .pipe(Effect.orDie, Effect.as(true));
        });
        const entries = yield* service.list();
        expect(Schema.is(IntegrationPluginsList)(entries)).toBe(true);
        expect(entries).toEqual([
          { id: "pi", name: "Pi", builtin: true },
          { id: "demo", name: "Demo", builtin: false, path, capabilities: { steer: true } },
        ]);
      }).pipe(Effect.provide(plugins(directory)));
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        const registry = yield* IntegrationRegistry;
        expect((yield* registry.get("demo")).name).toBe("Demo");
        expect(yield* fs.readFileString(log)).toBe("import\nimport\n");
        yield* Effect.flip(service.remove("pi", approve));
        yield* Effect.flip(
          service.remove("demo", (_, warning) => {
            expect(warning).toContain("unavailable");
            return decline();
          }),
        );
        expect(yield* registry.has("demo")).toBe(true);
        yield* service.remove("demo", approve);
        expect((yield* Effect.flip(registry.get("demo"))).integration).toBe("demo");
        expect((yield* registry.get()).id).toBe("pi");
        yield* service.install(path, approve);
        expect((yield* registry.get("demo")).name).toBe("Changed");
        expect(yield* fs.readFileString(log)).toBe("import\nimport\ndispose\nimport\n");
        yield* service.remove("demo", approve);
      }).pipe(Effect.provide(plugins(directory)));
      expect(
        yield* Effect.flatMap(IntegrationPlugins, (service) => service.list()).pipe(
          Effect.provide(plugins(directory)),
        ),
      ).toHaveLength(1);
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "isolates broken registrations, rejects malformed modules, reserved and duplicate IDs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const path = `${directory}/test.ts`;
      yield* fs.makeDirectory(`${directory}/integrations`);
      yield* fs.makeDirectory(`${directory}/integration-approvals`);
      yield* fs.writeFileString(`${directory}/integration-approvals/broken.json`, "bad");
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        const registry = yield* IntegrationRegistry;
        expect((yield* service.list()).find((entry) => entry.id === "broken")?.error).toContain(
          "Invalid integration",
        );
        expect(yield* registry.has("broken")).toBe(false);
        yield* service.remove("broken", approve);
        for (const source of [
          "export default {}",
          "export default {id:'demo', name:'Missing', open(){}, history:{inspect(){}, fork:'unsupported'}}",
          "export default {id:'demo', name:'Missing', open(){}, history:{inspect(){}, listMessages:true}}",
          "export default {id:'demo', name:'Missing', open(){}, history:{inspect(){}, readMessage:1}}",
          "export default {id:'demo', name:'Missing', open(){}, history:{inspect(){}, page:'invalid'}}",
          "export default {id:'../demo', name:'Bad', open(){}}",
          "export default { id:'pi', name:'Other', open(){} }",
        ]) {
          yield* fs.writeFileString(path, source);
          yield* Effect.flip(service.install(path, approve));
        }
        expect(yield* fs.readDirectory(`${directory}/integrations`)).toEqual([]);
        yield* fs.writeFileString(path, fixture(`${directory}/calls`));
        yield* service.install(path, approve);
        yield* fs.writeFileString(path, fixture(`${directory}/calls`, "Collision"));
        yield* Effect.flip(service.install(path, approve));
        expect((yield* registry.get("demo")).name).toBe("Demo");
      }).pipe(Effect.provide(plugins(directory)));
    }).pipe(Effect.provide(platform)),
);

it.effect.each([
  {
    name: "workspace() implies it",
    body: "async workspace(){ return { workingDirectory: '/cloud' }; },",
    capabilities: "{ tools: true }",
    remote: true,
  },
  {
    name: "cloud agents declare it",
    body: "",
    capabilities: "{ remoteWorkspace: true }",
    remote: true,
  },
  { name: "local agents omit it", body: "", capabilities: "{ tools: true }", remote: false },
])("publishes remoteWorkspace in descriptors when $name", ({ body, capabilities, remote }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const path = `${directory}/cloud.ts`;
    yield* fs.writeFileString(
      path,
      `export default { id: "cloud", name: "Cloud", capabilities: ${capabilities}, ${body} async open(){ throw Error("no"); } };`,
    );
    yield* Effect.gen(function* () {
      const service = yield* IntegrationPlugins;
      yield* service.install(path, approve);
      const info = (yield* service.list()).find((entry) => entry.id === "cloud");
      const registered = (yield* (yield* IntegrationRegistry).list()).find(
        (entry) => entry.id === "cloud",
      );
      for (const descriptor of [info, registered])
        if (remote) expect(descriptor?.capabilities?.remoteWorkspace).toBe(true);
        else expect(descriptor?.capabilities).toEqual({ tools: true });
    }).pipe(Effect.provide(plugins(directory)));
  }).pipe(Effect.provide(platform)),
);

it.effect(
  "never evaluates stray or changed snapshots, and isolates throwing getters on restart",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const path = `${directory}/test.ts`;
      const log = `${directory}/calls`;
      const flag = `${directory}/broken`;
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        yield* fs.writeFileString(path, fixture(log));
        yield* service.install(path, approve);
        yield* fs.writeFileString(
          path,
          `
        import { existsSync } from "node:fs";
        export default {
          id:"other", open(){},
          get name() {
            if (existsSync(${JSON.stringify(flag)})) throw Error("missing config");
            return "Other";
          }
        };`,
        );
        yield* service.install(path, approve);
      }).pipe(Effect.provide(plugins(directory)));
      yield* fs.writeFileString(flag, "true");
      yield* fs.writeFileString(`${directory}/integrations/demo.ts`, fixture(log, "Changed"));
      yield* fs.writeFileString(`${directory}/integrations/stray.ts`, fixture(log, "Stray"));
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        const entries = yield* service.list();
        expect(entries).toHaveLength(3);
        expect(entries.find((entry) => entry.id === "demo")?.error).toContain("approved source");
        expect(entries.find((entry) => entry.id === "other")?.error).toContain("missing config");
        expect(yield* fs.readFileString(log)).toBe("import\n");
        expect(yield* (yield* IntegrationRegistry).list()).toEqual([{ id: "pi", name: "Pi" }]);
      }).pipe(Effect.provide(plugins(directory)));
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "RPC requires confirmation from the initiating desktop and invalidates listings only after a change",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const path = `${directory}/test.ts`;
      const log = `${directory}/calls`;
      yield* fs.writeFileString(path, fixture(log));
      const connections = yield* ClientConnections;
      const connectionId = connections.socket();
      let answer: string | undefined;
      const messages: string[] = [];
      const events: string[] = [];
      const handlers = IntegrationPluginsRpc.toLayer(integrationPluginsHandlers).pipe(
        Layer.provide(
          Layer.mergeAll(
            plugins(directory),
            Layer.succeed(RendererConnection, { connectionId, correlationId: "install" }),
            Layer.succeed(ClientConnections, connections),
            fakeClientEvents({ broadcast: (event) => events.push(event.type) }),
            fakeRendererRequestCoordinator({
              requestUiForConnection: (id, scope, request) => {
                expect([id, scope, request.kind]).toEqual([
                  connectionId,
                  "integration-plugins",
                  "confirm",
                ]);
                messages.push(request.title);
                return Effect.succeed(answer);
              },
            }),
          ),
        ),
      );
      const client = yield* RpcTest.makeClient(IntegrationPluginsRpc).pipe(
        Effect.provide(handlers),
      );
      yield* Effect.flip(client["integrationPlugins.install"]({ path }));
      expect(messages).toEqual([]);
      connections.remoteDesktop(connectionId);
      yield* Effect.flip(client["integrationPlugins.install"]({ path }));
      answer = "false";
      yield* Effect.flip(client["integrationPlugins.install"]({ path }));
      expect(yield* fs.exists(log)).toBe(false);
      expect(events).toEqual([]);
      answer = "true";
      expect(yield* client["integrationPlugins.install"]({ path })).toHaveLength(2);
      expect(yield* client["integrationPlugins.list"]({})).toHaveLength(2);
      answer = "false";
      yield* Effect.flip(client["integrationPlugins.update"]({ id: "demo" }));
      answer = "true";
      expect(yield* client["integrationPlugins.update"]({ id: "demo", path })).toHaveLength(2);
      expect(yield* client["integrationPlugins.remove"]({ id: "demo" })).toHaveLength(1);
      expect(messages).toEqual([
        "Install integration?",
        "Install integration?",
        "Install integration?",
        "Update integration?",
        "Update integration?",
        "Remove integration?",
      ]);
      expect(events).toEqual([
        "integration-plugins-changed",
        "integration-plugins-changed",
        "integration-plugins-changed",
      ]);
      yield* fs.writeFileString(
        path,
        'export default { id:"demo", name:"Fails to dispose", open(){}, async dispose(){ throw Error("cleanup"); } }',
      );
      yield* client["integrationPlugins.install"]({ path });
      const failure = yield* Effect.flip(client["integrationPlugins.remove"]({ id: "demo" }));
      expect(failure.message).toContain("shutdown failed");
      expect(events).toHaveLength(5);
      expect(yield* client["integrationPlugins.list"]({})).toHaveLength(1);
      expect(yield* fs.readDirectory(`${directory}/integration-approvals`)).toEqual([]);
    }).pipe(Effect.provide(Layer.merge(platform, ClientConnectionsLive))),
);

it("routes settings tools through the window, rejects self-approval and blocks widget mutations", () => {
  const decode = Schema.decodeUnknownSync(AgentSettingsInvocation, { onExcessProperty: "error" });
  for (const action of ["list", "install", "update", "remove", "set-enabled", "set-icon"]) {
    const name = `settings.integrations.${action}`;
    const args =
      action === "list"
        ? {}
        : action === "install"
          ? { path: "/demo.ts" }
          : {
              id: "demo",
              ...(action === "set-enabled" ? { enabled: true } : null),
              ...(action === "set-icon" ? { icon: "lake" } : null),
            };
    expect(isBackendAgentSetting(name)).toBe(false);
    expect(decode({ name, arguments: args }).name).toBe(name);
    expect(() => decode({ name, arguments: { ...args, userApproved: true } })).toThrow();
    if (action !== "list") expect(() => assertWidgetCommand(name)).toThrow();
  }
});

const versioned = (log: string, version: string, options: { id?: string; fail?: boolean } = {}) => `
  import type { CakeIntegration } from "cake/integration-sdk";
  import { appendFileSync, writeFileSync } from "node:fs";
  const record = (operation: string) => appendFileSync(${JSON.stringify(log)}, operation + "\\n");
  record("import ${version}");
  export default {
    id: ${JSON.stringify(options.id ?? "demo")}, name: "${version}",
    async initialize({ dataDir }) {
      record("initialize ${version} " + dataDir);
      ${options.fail ? 'throw new Error("no token");' : ""}
      writeFileSync(dataDir + "/token", "${version}");
    },
    async create({ dataDir }) { record("create ${version} " + dataDir); return "native"; },
    async open({ dataDir }) { record("open ${version} " + dataDir); throw Error("not requested"); },
    async dispose() { record("dispose ${version}"); },
  } satisfies CakeIntegration;
`;
const sha = (source: string) => createHash("sha256").update(source).digest("hex");

it.effect(
  "provisions a private dataDir, initializes on install, start and update, passes it to sessions and keeps it",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const path = `${directory}/demo.ts`;
      const log = `${directory}/calls`;
      const dataDir = `${directory}/integration-data/demo`;
      const calls = () =>
        fs.readFileString(log).pipe(Effect.map((text) => text.trim().split("\n")));
      yield* fs.writeFileString(path, versioned(log, "v1"));
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        const registry = yield* IntegrationRegistry;
        yield* service.install(path, approve);
        expect(((yield* fs.stat(dataDir)).mode & 0o777).toString(8)).toBe("700");
        expect(yield* calls()).toEqual(["import v1", `initialize v1 ${dataDir}`]);
        const live = yield* registry.get("demo");
        yield* Effect.promise(() =>
          live.create!({ sessionId: "session", workingDirectory: directory }),
        );
        yield* Effect.flip(
          Effect.tryPromise(() =>
            live.open({
              sessionId: "session",
              integrationId: "demo",
              nativeRef: "native",
              workingDirectory: directory,
              host: { resources: async () => ({ instructions: "" }) },
              emit: () => {},
            }),
          ),
        );
        expect((yield* calls()).slice(2)).toEqual([`create v1 ${dataDir}`, `open v1 ${dataDir}`]);
        const next = versioned(log, "v2");
        yield* fs.writeFileString(path, next);
        yield* service.update({ id: "demo" }, (title, message) => {
          expect(title).toBe("Update integration?");
          expect(message).toContain(JSON.stringify(path));
          expect(message).toContain(`SHA-256: ${sha(next)}`);
          expect(message).not.toContain("active session");
          return approve();
        });
        expect((yield* registry.get("demo")).name).toBe("v2");
        expect((yield* calls()).slice(4)).toEqual([
          "import v2",
          `initialize v2 ${dataDir}`,
          "dispose v1",
        ]);
        expect((yield* service.list()).find((entry) => entry.id === "demo")).toEqual({
          id: "demo",
          name: "v2",
          builtin: false,
          path,
        });
      }).pipe(Effect.provide(plugins(directory)));
      yield* fs.writeFileString(path, versioned(log, "v3"));
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        expect((yield* (yield* IntegrationRegistry).get("demo")).name).toBe("v2");
        expect((yield* calls()).slice(7)).toEqual(["import v2", `initialize v2 ${dataDir}`]);
        expect(yield* fs.readFileString(`${dataDir}/token`)).toBe("v2");
        yield* service.remove("demo", (_, message) => {
          expect(message).toContain("data directory");
          return approve();
        });
        expect(yield* fs.readFileString(`${dataDir}/token`)).toBe("v2");
      }).pipe(Effect.provide(plugins(directory)));
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "update leaves the running integration untouched when declined, mismatched or failing to initialize",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const path = `${directory}/demo.ts`;
      const log = `${directory}/calls`;
      const snapshot = `${directory}/integrations/demo.ts`;
      const calls = () =>
        fs.readFileString(log).pipe(Effect.map((text) => text.trim().split("\n")));
      yield* fs.writeFileString(path, versioned(log, "v1"));
      yield* Effect.gen(function* () {
        const service = yield* IntegrationPlugins;
        const registry = yield* IntegrationRegistry;
        yield* service.install(path, approve);
        const original = yield* registry.get("demo");
        const approved = yield* fs.readFileString(snapshot);
        const unchanged = Effect.gen(function* () {
          expect(yield* registry.get("demo")).toBe(original);
          expect(yield* fs.readFileString(snapshot)).toBe(approved);
          expect(yield* calls()).not.toContain("dispose v1");
        });
        yield* Effect.flip(service.update({ id: "pi" }, approve));
        yield* Effect.flip(service.update({ id: "missing", path }, approve));

        // Two live sessions are part of the decision; declining evaluates nothing.
        const probes: Array<{ has: boolean; name: string }> = [];
        yield* registry.attachSessions({
          count: (id) => (id === "demo" ? 2 : 0),
          close: (id) =>
            Effect.gen(function* () {
              probes.push({
                has: yield* registry.has(id),
                name: (yield* Effect.orDie(registry.get(id))).name,
              });
            }),
        });
        yield* fs.writeFileString(path, versioned(log, "declined"));
        const declined = yield* Effect.flip(
          service.update({ id: "demo" }, (_, message) => {
            expect(message).toContain("2 active sessions will reconnect.");
            return decline();
          }),
        );
        expect(declined.message).toContain("not approved");
        expect(yield* calls()).not.toContain("import declined");
        yield* unchanged;

        yield* fs.writeFileString(path, versioned(log, "other", { id: "other" }));
        const mismatched = yield* Effect.flip(service.update({ id: "demo" }, approve));
        expect(mismatched.message).toContain("Expected integration demo, got other");
        expect(yield* calls()).not.toContain(
          `initialize other ${directory}/integration-data/other`,
        );
        expect(yield* registry.has("other")).toBe(false);
        yield* unchanged;

        yield* fs.writeFileString(path, versioned(log, "broken", { fail: true }));
        const broken = yield* Effect.flip(service.update({ id: "demo" }, approve));
        expect(broken.message).toContain("failed to initialize: no token");
        yield* unchanged;
        expect(probes).toEqual([]);

        // The successful swap keeps the ID registered while live sessions close.
        yield* fs.writeFileString(path, versioned(log, "v2"));
        yield* service.update({ id: "demo" }, approve);
        expect(probes).toEqual([{ has: true, name: "v2" }]);
        expect(yield* calls()).toContain("dispose v1");
      }).pipe(Effect.provide(plugins(directory)), Effect.scoped);
    }).pipe(Effect.provide(platform)),
);
