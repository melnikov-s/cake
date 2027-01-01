import type { SpeechEndModel } from "../../../src/contracts/dictation/speech-end";
import type { CakeEvent } from "../../../src/contracts/application/cake-rpc-contract";
import type { AgentControlSource } from "../../../src/renderer/app-control/app-control-data";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ModelType, ModelTypeMap } from "@earendil-works/pi-ai";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { Effect, FileSystem, Layer, ManagedRuntime, Schema, Stream } from "effect";
import { describe, expect, it, vi } from "vitest";
import { applySnapshot, toSnapshot, createStore, mount } from "r-state-tree";
import { DesktopConnectionStore } from "../../../src/renderer/stores/DesktopConnectionStore";
import type { DesktopSharingState } from "../../../src/contracts/desktop/desktop-sharing-data";
import {
  changeVocabulary,
  emptyVocabulary,
  listVocabulary,
} from "../../../src/contracts/dictation/vocabulary";
import { createTestClient } from "./test-client";
import { localSpeechState, speechOutputSettings } from "../../helpers/speech-output";
import {
  defaultApplicationState,
  type ApplicationState as ApplicationValue,
} from "../../../src/contracts/application/application-data";
import * as application from "../../../src/domain/application/application";
import { isBackendAgentSetting } from "../../../src/contracts/application/agent-settings-tools";
import * as backendSettings from "../../../src/domain/application/agentSettings";
import { piModelRegistry } from "../../helpers/fakes/piModels";
import { PiModels } from "../../../src/services/pi/PiModels";
import { DiskWrites } from "../../../src/services/diagnostics/DiskWrites";
import { AbandonedHelpers } from "../../../src/services/diagnostics/AbandonedHelpers";
import { Freezes } from "../../../src/services/diagnostics/Freezes";
import { NetworkUse } from "../../../src/services/diagnostics/NetworkUse";
import { ProcessUse } from "../../../src/services/diagnostics/ProcessUse";
import { ResourceIncidents } from "../../../src/services/diagnostics/ResourceIncidents";
import { WidgetPackages } from "../../../src/services/widgets/WidgetPackages";
import type { PiModel, PiNonChatModel } from "../../../src/contracts/pi/model-data";
import { defaultCakePrompts } from "../../../src/contracts/application/cake-prompt-defaults";
import * as presets from "../../../src/domain/model-presets/modelPresets";
import { updateNonChatModelPreference } from "../../../src/domain/model-preferences/non-chat-model-preferences";
import { loadMcpSettings, mutateMcpSettings } from "../../../src/domain/mcp/mcp-settings";
import {
  MCP_STORED_SECRET,
  McpSettingsSnapshot,
} from "../../../src/contracts/pi/mcp-settings-data";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import { modelPresetPromptsTestLayer } from "../helpers/modelPresetPrompts";
import type { ModelPresetPrompts } from "../../../src/services/storage/ModelPresetPrompts";
import { makeMcpSettingsLayer } from "../../../src/services/pi/McpSettings";
import { PiSettings, makePiSettingsLayer } from "../../../src/services/pi/PiSettings";
import { mergePiDocumentSetting } from "../../../src/services/pi/live/PiSettingsLive";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { createCakeSettingsOperations } from "../../../src/domain/application/cake-settings-operations";
import { createCakeWidgetPackageOperations } from "../../../src/domain/application/cake-widget-package-operations";
import { createGlobalControlOperations } from "../../../src/domain/application/cake-global-control-operations";
import { createCakeNonChatModelOperations } from "../../../src/domain/model-preferences/cake-non-chat-model-operations";
import { cakeChatControlTools } from "../../../src/contracts/application/window-control-definitions";
import {
  AgentSettingsInvocation,
  SpeechInputPreferencesView,
  agentSettingsOperations,
} from "../../../src/contracts/application/agent-settings-schema";
import type { Client } from "../../../src/renderer/client/Client";
import {
  jsonObjectSchema,
  type JsonObject,
} from "../../../src/contracts/serialization/json-contract";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { slashCommandSchema } from "../../../src/contracts/conversations/session-contract";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import {
  defaultSpeechInputPreferences,
  speechInputControls,
} from "../../../src/utils/speech-input-settings";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeClientEvents } from "../../helpers/fakes/clientEvents";
import { fakeProjectAccess } from "../../helpers/fakes/projectAccess";

async function fixture(
  catalogs: {
    chat?: PiModel[];
    nonChat?: PiNonChatModel[];
    packages?: { name: string; version: string }[];
  } = {},
) {
  let saved: ApplicationValue = defaultApplicationState();
  let document = "{}";
  const files = new Map<string, string>();
  const reads: string[] = [];
  const reloads: string[] = [];
  const catalogRefreshes: string[] = [];
  const piEvents: CakeEvent[] = [];
  const manager = SettingsManager.fromStorage(
    {
      withLock(scope, update) {
        if (scope !== "global") {
          update(undefined);
          return;
        }
        const next = update(document);
        if (next !== undefined) document = next;
      },
    },
    { projectTrusted: true },
  );
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      modelPresetPromptsTestLayer,
      fakeClientEvents({
        sendTo: () => false,
        broadcast: (event) => {
          piEvents.push(event);
        },
      }),
      ApplicationState.layer.pipe(
        Layer.provide(
          Layer.succeed(
            ApplicationStorage,
            ApplicationStorage.of({
              load: () => Effect.succeed({ state: saved, source: "current" }),
              save: (value) =>
                Effect.sync(() => {
                  saved = value;
                }),
            }),
          ),
        ),
      ),
      makePiSettingsLayer(manager, (update) =>
        Effect.sync(() => {
          document = JSON.stringify(mergePiDocumentSetting(JSON.parse(document), update));
        }),
      ),
      makeMcpSettingsLayer("/backend/agent", {
        read: (path) => {
          reads.push(path);
          return files.get(path) ?? "";
        },
        write: (path, value) => {
          files.set(path, value);
        },
      }),
      fakeProjectAccess({ isAllowed: (path) => Effect.succeed(path === "/project") }),
      fakeCakeSessionRuntimes({
        refreshModels: () => Effect.sync(() => void catalogRefreshes.push("sessions")),
        reloadAll: () =>
          Effect.sync(() => {
            reloads.push("all");
          }),
        reloadWorkingDirectory: (path) =>
          Effect.sync(() => {
            reloads.push(path);
          }),
      }),
    ),
  );
  await runtime.runPromise(Effect.flatMap(ApplicationState, (owner) => owner.initialize()));
  let revision = 0;
  const publish = async (state: ApplicationValue) => {
    root.root.settingsStore.applyApplicationState(++revision, state);
    return state;
  };
  const execute = <A, E>(
    effect: Effect.Effect<A, E, ApplicationState | ModelPresetPrompts>,
    options?: { signal?: AbortSignal },
  ) => runtime.runPromise(effect, options);
  const packageSnapshot = {
    directory: "/backend/widget-packages",
    packages: catalogs.packages ?? [{ name: "d3", version: "7.9.0" }],
  };
  const widgetInstall = vi.fn<Client["widgetPackages"]["install"]>(async () => packageSnapshot);
  const widgetRemove = vi.fn<Client["widgetPackages"]["remove"]>(async () => ({
    ...packageSnapshot,
    packages: [],
  }));
  const integrationUpdate = vi.fn<Client["integrationPlugins"]["update"]>(async () => [
    { id: "pi", name: "Pi", builtin: true },
    { id: "example", name: "Example v2", builtin: false, path: "/moved/example.ts" },
  ]);
  const integrationEnabled = vi.fn<Client["integrationPlugins"]["setEnabled"]>(
    async ({ id, enabled }) => [
      { id: "pi", name: "Pi", builtin: true },
      { id, name: "Example", builtin: true, enabled },
    ],
  );
  const integrationIcon = vi.fn<Client["integrationPlugins"]["setIcon"]>(async ({ id }) => [
    { id: "pi", name: "Pi", builtin: true },
    {
      id,
      name: "Example",
      builtin: false,
      icon: { mimeType: "image/png", data: "aWNvbg==" },
      iconChosen: true,
    },
    { id: "other", name: "Other", builtin: false, icon: "lake" },
  ]);
  const login = vi.fn<Client["models"]["login"]>(async () => {});
  const logout = vi.fn<Client["models"]["logout"]>(async () => {});
  const nativePrompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("00000000-0000-4000-8000-000000000001"),
  );
  const root = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: [
      sessionSummary({ sessionId: "calling", projectPath: "/project" }),
      sessionSummary({
        sessionId: "other",
        projectPath: "/project",
        workingDirectory: "/elsewhere",
      }),
    ],
    client: {
      widgetPackages: {
        list: async () => packageSnapshot,
        install: widgetInstall,
        remove: widgetRemove,
      },
      application: {
        getState: () => execute(Effect.flatMap(ApplicationState, (owner) => owner.current())),
      },
      piSettings: {
        get: (options) =>
          runtime.runPromise(
            Effect.flatMap(PiSettings, (settings) => settings.load()),
            options,
          ),
        update: (input, options) =>
          runtime.runPromise(
            Effect.flatMap(PiSettings, (settings) => settings.update(input)),
            options,
          ),
        reload: (options) =>
          runtime.runPromise(
            Effect.flatMap(PiSettings, (settings) => settings.load()),
            options,
          ),
      },
      mcpSettings: {
        get: (input, options) => runtime.runPromise(loadMcpSettings(input), options),
        mutate: (input, options) => runtime.runPromise(mutateMcpSettings(input), options),
      },
      nonChatModels: {
        list: async () => [],
        updatePreference: async (input, options) => {
          const value = await execute(updateNonChatModelPreference(input), options);
          await publish(saved);
          return value;
        },
      },
      models: { list: async () => [], refresh: async () => {}, login, logout },
      integrationPlugins: {
        update: integrationUpdate,
        setEnabled: integrationEnabled,
        setIcon: integrationIcon,
      },
      sessionChats: { prompt: nativePrompt },
      modelPresets: {
        list: (options) => execute(presets.list(), options),
        readPrompt: ({ id }, options) => execute(presets.readPrompt(id), options),
        create: async (input, options) => {
          const value = await execute(presets.create(input), options);
          await publish(saved);
          return value;
        },
        update: async (input, options) => {
          const value = await execute(presets.update(input), options);
          await publish(saved);
          return value;
        },
        reorder: (input, options) => execute(presets.reorder(input), options),
        remove: (id, options) => execute(presets.remove(id), options),
        setDefault: (id, options) => execute(presets.setDefault(id), options),
      },
      workspaces: {
        setUtilityModel: async (model, options) =>
          publish(await execute(application.setUtilityModel(model), options)),
        setGlobalCustomInstructions: async (value, options) =>
          publish(await execute(application.setGlobalCustomInstructions(value), options)),
        setCakePrompts: async (value, options) =>
          publish(await execute(application.setCakePrompts(value), options)),
      },
      projectWorkflow: {
        mutateGlobal: async (input, options) =>
          (await execute(application.mutateGlobalSessionLabels(input.mutation), options))
            .globalSessionLabels,
      },
    },
  });
  await publish(saved);
  const source = {
    kind: "project-session" as const,
    sessionId: "calling",
    title: "Calling",
    projectPath: "/project",
    workingDirectory: "/project",
  };
  const dispatch = vi.fn(
    (
      command: string,
      input: JsonObject,
      signal: AbortSignal,
      caller: AgentControlSource = source,
    ) => {
      signal.throwIfAborted();
      if (!isBackendAgentSetting(command))
        return root.root.applicationControlStore.invoke(
          { name: command, arguments: input },
          caller,
        );
      return runtime
        .runPromise(
          Schema.decodeUnknownEffect(AgentSettingsInvocation)(
            { name: command, arguments: input },
            { onExcessProperty: "error" },
          ).pipe(
            Effect.flatMap((invocation) => backendSettings.invoke(invocation, caller)),
            Effect.provide(piModelRegistry),
            Effect.provideService(
              PiModels,
              PiModels.of({
                list: () => Effect.succeed(catalogs.chat ?? []),
                listNonChat: () => Effect.succeed(catalogs.nonChat ?? []),
                refreshCatalog: () => Effect.sync(() => void catalogRefreshes.push("network")),
                refreshStaleCatalog: () => Effect.void,
                catalogChanges: () => Stream.empty,
                login: () => Effect.die("Interactive login must stay renderer-owned"),
                logout: (provider) => Effect.promise((signal) => logout({ provider }, { signal })),
                resolve: (selection) => Effect.succeed(selection),
                complete: () => Effect.die("Unexpected completion"),
                generateImage: () => Effect.die("Unexpected image"),
                classify: () => Effect.die("Unexpected classification"),
              }),
            ),
            Effect.provide(
              Layer.mergeAll(
                Layer.mock(DiskWrites, {}),
                Layer.mock(AbandonedHelpers, {}),
                Layer.mock(Freezes, {}),
                Layer.mock(NetworkUse, {}),
                Layer.mock(ProcessUse, {}),
                Layer.mock(ResourceIncidents, {}),
                FileSystem.layerNoop({}),
              ),
            ),
            Effect.provideService(
              WidgetPackages,
              WidgetPackages.of({
                directory: packageSnapshot.directory,
                list: () => Effect.succeed(packageSnapshot),
                install: (specifier) =>
                  Effect.promise((signal) =>
                    widgetInstall({ specifier, userApproved: true }, { signal }),
                  ),
                remove: (name) => Effect.promise((signal) => widgetRemove({ name }, { signal })),
              }),
            ),
          ),
          { signal },
        )
        .then(async (result) => {
          await publish(saved);
          return result;
        });
    },
  );
  const registry = new CakeOperationRegistry([
    ...createCakeSettingsOperations(dispatch),
    ...createCakeWidgetPackageOperations(dispatch),
  ]);
  const call = (command: string, input: JsonObject = {}, signal = new AbortController().signal) =>
    registry.invoke({ command, input }, { signal, toolCallId: "settings-test", runtime: {} });
  return {
    root,
    runtime,
    files,
    reads,
    reloads,
    catalogRefreshes,
    piEvents,
    registry,
    dispatch,
    call,
    login,
    logout,
    nativePrompt,
    widgetInstall,
    widgetRemove,
    integrationUpdate,
    integrationEnabled,
    integrationIcon,
    manager,
    saved: () => saved,
    document: () => JSON.parse(document),
    async dispose() {
      root[Symbol.dispose]();
      await runtime.dispose();
    },
  };
}

function value(result: Awaited<ReturnType<CakeOperationRegistry["invoke"]>>) {
  return Schema.decodeUnknownSync(
    Schema.Struct({ result: Schema.Struct({ value: Schema.Unknown }) }),
  )(result.structuredContent).result.value;
}

describe("Agent Settings through the real application-control/Client/domain boundary", () => {
  it("bounds provider discovery, filters before paging and inspects one full model", async () => {
    const chat: PiModel[] = Array.from({ length: 61 }, (_, index) => ({
      provider: index % 2 ? "other" : "fixture",
      providerName: "Fixture provider",
      id: `model-${index}`,
      name: `Model ${index}`,
      reasoning: true,
      supportedThinkingLevels: ["off", "high"],
      fastMode: true,
      input: ["text", "image"],
      authenticated: true,
      available: true,
      authTypes: ["api_key", "oauth"],
    }));
    const nonChat: PiNonChatModel[] = [
      {
        type: "image",
        provider: "fixture",
        providerName: "Fixture provider",
        id: "image-model",
        name: "Image model",
        input: ["text"],
        authenticated: true,
        available: true,
        authTypes: ["api_key"],
      },
    ];
    const h = await fixture({ chat, nonChat });
    try {
      const first = value(await h.call("settings.providers.list"));
      expect(first).toMatchObject({ total: 62, offset: 0, nextOffset: 20 });
      const page = Schema.decodeUnknownSync(Schema.Struct({ items: Schema.Array(Schema.Unknown) }))(
        first,
      );
      expect(page.items).toHaveLength(20);
      expect(page.items[0]).toEqual({
        id: "model-0",
        provider: "fixture",
        name: "Model 0",
        type: "chat",
        authenticated: true,
        available: true,
      });
      expect(value(await h.call("settings.providers.list", { limit: 50 }))).toMatchObject({
        nextOffset: 50,
      });
      expect(value(await h.call("settings.providers.list", { offset: 60 }))).toMatchObject({
        items: [{ id: "model-60" }, { id: "image-model" }],
        nextOffset: null,
      });
      expect(
        value(
          await h.call("settings.providers.list", {
            provider: "fixture",
            type: "chat",
            query: "Model",
            offset: 1,
            limit: 1,
          }),
        ),
      ).toMatchObject({ total: 31, items: [{ id: "model-2" }], nextOffset: 2 });
      expect(value(await h.call("settings.providers.list", { type: "classifier" }))).toMatchObject({
        items: [],
        total: 0,
        nextOffset: null,
      });
      expect(
        value(
          await h.call("settings.providers.info", {
            provider: "fixture",
            modelId: "model-0",
            type: "chat",
          }),
        ),
      ).toMatchObject({
        availableThinkingLevels: ["off", "high"],
        authTypes: ["api_key", "oauth"],
      });
      expect(
        value(
          await h.call("settings.providers.info", {
            provider: "fixture",
            modelId: "image-model",
            type: "image",
          }),
        ),
      ).toEqual(nonChat[0]);
      await expect(
        h.call("settings.providers.info", {
          provider: "fixture",
          modelId: "missing",
          type: "chat",
        }),
      ).rejects.toThrow("Unknown");
      for (const limit of [0, -1, 51, 1.5])
        await expect(h.call("settings.providers.list", { limit })).rejects.toThrow();
      await expect(h.call("settings.providers.list", { offset: -1 })).rejects.toThrow();
      expect(value(await h.call("settings.providers.refresh"))).toEqual({ refreshed: true });
      expect(h.catalogRefreshes).toEqual(["network", "sessions"]);
      expect(h.piEvents).toEqual([{ type: "models-catalog-changed" }]);
      expect(value(await h.call("settings.providers.logout", { provider: "fixture" }))).toEqual({
        provider: "fixture",
        disconnected: true,
      });
      expect(h.piEvents).toHaveLength(2);
      expect(
        value(await h.call("settings.providers.login", { provider: "fixture", authType: "oauth" })),
      ).toEqual({ provider: "fixture", authorized: true });
    } finally {
      await h.dispose();
    }
  });

  it("bounds widget package discovery and filters before pagination", async () => {
    const packages = Array.from({ length: 61 }, (_, index) => ({
      name: `package-${index}`,
      version: "1.0.0",
    }));
    const h = await fixture({ packages });
    try {
      const first = value(await h.call("settings.widgets.list"));
      expect(first).toMatchObject({ total: 61, offset: 0, nextOffset: 20 });
      expect(
        Schema.decodeUnknownSync(Schema.Struct({ items: Schema.Array(Schema.Unknown) }))(first)
          .items,
      ).toHaveLength(20);
      expect(value(await h.call("settings.widgets.list", { limit: 50 }))).toMatchObject({
        nextOffset: 50,
      });
      expect(value(await h.call("settings.widgets.list", { offset: 60 }))).toMatchObject({
        items: [packages[60]],
        nextOffset: null,
      });
      expect(
        value(await h.call("settings.widgets.list", { query: "package-6", offset: 1, limit: 1 })),
      ).toMatchObject({ items: [packages[60]], total: 2, nextOffset: null });
      expect(value(await h.call("settings.widgets.list", { query: "absent" }))).toMatchObject({
        items: [],
        nextOffset: null,
      });
      for (const limit of [0, 51, 1.5])
        await expect(h.call("settings.widgets.list", { limit })).rejects.toThrow();
      expect(
        value(await h.call("settings.widgets.install", { specifier: "d3", userApproved: true })),
      ).toEqual({ installed: true, specifier: "d3" });
    } finally {
      await h.dispose();
    }
  });
  it("lists, installs only approved widget dependencies, and removes through the shared package Client", async () => {
    const h = await fixture();
    try {
      expect(value(await h.call("settings.widgets.list"))).toMatchObject({
        directory: "/backend/widget-packages",
        items: [{ name: "d3" }],
        total: 1,
        nextOffset: null,
      });
      await expect(h.call("settings.widgets.install", { specifier: "d3" })).rejects.toThrow();
      expect(h.widgetInstall).not.toHaveBeenCalled();
      await h.call("settings.widgets.install", { specifier: "d3", userApproved: true });
      expect(h.widgetInstall).toHaveBeenCalledWith(
        { specifier: "d3", userApproved: true },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(value(await h.call("settings.widgets.remove", { name: "d3" }))).toMatchObject({
        name: "d3",
        removed: true,
      });
      expect(h.widgetRemove).toHaveBeenCalledWith(
        { name: "d3" },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    } finally {
      await h.dispose();
    }
  });
  it("updates an integration in place through the window's Client without granting approval", async () => {
    const h = await fixture();
    try {
      await expect(
        h.call("settings.integrations.update", { id: "example", userApproved: true }),
      ).rejects.toThrow();
      expect(h.integrationUpdate).not.toHaveBeenCalled();
      const input = { id: "example", path: "/moved/example.ts" };
      expect(value(await h.call("settings.integrations.update", input))).toEqual([
        { id: "pi", name: "Pi", builtin: true },
        { id: "example", name: "Example v2", builtin: false, path: "/moved/example.ts" },
      ]);
      expect(h.integrationUpdate).toHaveBeenCalledWith(
        input,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    } finally {
      await h.dispose();
    }
  });
  it("chooses an integration's icon by name or file, and never shows an agent image bytes", async () => {
    const h = await fixture();
    try {
      const input = { id: "example", icon: { path: "~/lake.png" } };
      expect(value(await h.call("settings.integrations.set-icon", input))).toEqual([
        { id: "pi", name: "Pi", builtin: true },
        {
          id: "example",
          name: "Example",
          builtin: false,
          icon: { mimeType: "image/png", sizeBytes: 4 },
          iconChosen: true,
        },
        { id: "other", name: "Other", builtin: false, icon: "lake" },
      ]);
      expect(h.integrationIcon).toHaveBeenCalledWith(input, expect.anything());
      for (const icon of ["volcano", { mimeType: "image/png", data: "aWNvbg==" }])
        await expect(
          h.call("settings.integrations.set-icon", { id: "example", icon }),
        ).rejects.toThrow();
      expect(h.integrationIcon).toHaveBeenCalledTimes(1);
    } finally {
      await h.dispose();
    }
  });
  it("turns a built-in integration on and off through the window's Client", async () => {
    const h = await fixture();
    try {
      for (const enabled of [true, false]) {
        const input = { id: "cake.example", enabled };
        expect(value(await h.call("settings.integrations.set-enabled", input))).toContainEqual({
          id: "cake.example",
          name: "Example",
          builtin: true,
          enabled,
        });
        expect(h.integrationEnabled).toHaveBeenLastCalledWith(
          input,
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
      }
    } finally {
      await h.dispose();
    }
  });
  it("discloses all Settings scopes and exact help; shared input schemas reject malformed and unknown fields before dispatch", async () => {
    const h = await fixture();
    try {
      expect(h.registry.help()).toContain("settings —");
      const cakeChat = new CakeOperationRegistry(
        createGlobalControlOperations(
          {
            tools: cakeChatControlTools(),
            invoke: (invocation, signal) =>
              h.dispatch(
                invocation.name,
                Schema.decodeUnknownSync(jsonObjectSchema)(invocation.arguments),
                signal,
              ),
          },
          () => ({ provider: "fixture", modelId: "chat", thinkingLevel: "off", fastMode: false }),
        ),
      );
      expect(cakeChat.operationHelp("settings.update")).toContain("contextLimitTokens");
      expect(
        (
          await cakeChat.invoke(
            { command: "settings.models.get" },
            { signal: new AbortController().signal, toolCallId: "cake-chat", runtime: {} },
          )
        ).structuredContent,
      ).toMatchObject({
        command: "settings.models.get",
        result: { ok: true, value: { nonChatPreferences: {} } },
      });
      h.dispatch.mockClear();
      expect(h.registry.operationHelp("settings.list")).toContain("category");
      expect(h.registry.operationHelp("settings.mcp.update")).toContain("callbackPort");
      expect(h.registry.operationHelp("settings.providers.login")).toContain("user interaction");
      expect(
        cakeChatControlTools().filter((tool) =>
          agentSettingsOperations.some((op) => op.command === tool.command),
        ),
      ).toHaveLength(agentSettingsOperations.length);
      for (const [command, input] of [
        ["settings.mcp.get", { scope: "project", projectPath: "/arbitrary" }],
        ["settings.mcp.get", { scope: "backend", revealSecrets: true }],
        [
          "settings.mcp.update",
          {
            scope: "backend",
            revision: "x",
            name: "docs",
            action: "save",
            config: { command: "server", timeout: -1 },
          },
        ],
        [
          "settings.providers.login",
          { provider: "fixture", authType: "token", apiKey: "never-store-in-transcript" },
        ],
      ] as const)
        await expect(h.call(command, input)).rejects.toThrow();
      expect(h.dispatch).not.toHaveBeenCalled();
      // Catalog values are validated per key by the backend, before any write.
      const before = h.saved();
      for (const input of [
        { key: "pi.codemodeInlineBudget", value: -1 },
        { key: "pi.unknown", value: true },
        { key: "models.chatPreference", value: null },
      ])
        await expect(h.call("settings.update", input)).rejects.toThrow();
      expect(h.saved()).toBe(before);
      expect(h.document()).toEqual({});
      h.dispatch.mockClear();
      await expect(
        h.root.root.applicationControlStore.invoke({
          name: "settings.mcp.get",
          arguments: { scope: "backend", revealSecrets: true },
        }),
      ).rejects.toThrow();
    } finally {
      await h.dispose();
    }
  });

  it("publishes authoritative Pi settings after backend update/reload for observing windows", async () => {
    const h = await fixture();
    try {
      await h.call("settings.update", { key: "pi.autoCompact", value: false });
      const current = await h.runtime.runPromise(
        Effect.flatMap(PiSettings, (settings) => settings.load()),
      );
      expect(h.piEvents).toEqual([{ type: "pi-settings-changed", settings: current }]);
      await h.call("settings.pi.reload");
      expect(h.piEvents).toEqual([
        { type: "pi-settings-changed", settings: current },
        { type: "models-catalog-changed" },
        { type: "pi-settings-changed", settings: current },
      ]);
      expect(h.reloads).toEqual(["all", "all"]);
    } finally {
      await h.dispose();
    }
  });

  it("persists codemode/tool-search/native settings, presets, utility, instructions and every automation prompt through their existing authorities", async () => {
    const h = await fixture();
    try {
      await h.call("settings.update", {
        key: "pi.defaultTools",
        value: ["+codemode", "+tool_search"],
      });
      await h.call("settings.update", { key: "pi.codemodeInlineBudget", value: 0 });
      await h.call("settings.update", { key: "pi.shellPath", value: "/bin/fixture" });
      expect(h.manager.getDefaultTools()).toContain("codemode");
      expect(h.manager.getDefaultTools()).toContain("tool_search");
      expect(h.document()).toMatchObject({
        defaultTools: ["+codemode", "+tool_search"],
        codemode: { inlineBudget: 0 },
        shellPath: "/bin/fixture",
      });
      await h.call("settings.update", { key: "pi.defaultTools", value: null });
      expect(h.document()).toHaveProperty("defaultTools", ["+codemode"]);
      const created = Schema.decodeUnknownSync(
        Schema.Struct({ presets: Schema.Array(Schema.Struct({ id: Schema.String })) }),
      )(
        value(
          await h.call("settings.presets.create", {
            name: "Fixture",
            provider: "fixture",
            modelId: "chat",
            prompt: "  Exact tool guidance.\r\n\n",
            thinkingLevel: "off",
            fastMode: false,
          }),
        ),
      );
      await h.call("settings.update", {
        key: "models.defaultPreset",
        value: created.presets[0]!.id,
      });
      await h.call("settings.presets.reorder", { ids: [created.presets[0]!.id] });
      expect(h.saved().defaultModelPresetId).toBe(created.presets[0]!.id);
      expect(
        value(await h.call("settings.presets.prompt", { id: created.presets[0]!.id })),
      ).toMatchObject({ prompt: "  Exact tool guidance.\r\n\n" });
      expect(h.saved().modelPresets[0]?.promptFile).toMatch(/\.md$/);
      expect(
        await h.root.root.settingsStore.modelPresets.readPrompt(created.presets[0]!.id),
      ).toMatchObject({ prompt: "  Exact tool guidance.\r\n\n" });
      await h.root.root.settingsStore.modelPresets.updatePreset({
        ...h.saved().modelPresets[0]!,
        prompt: "Written through Settings.",
      });
      expect(
        value(await h.call("settings.presets.prompt", { id: created.presets[0]!.id })),
      ).toMatchObject({ prompt: "Written through Settings." });
      await h.call("settings.presets.update", {
        ...h.saved().modelPresets[0]!,
        prompt: "",
        name: "Updated fixture",
        fastMode: true,
      });
      expect(h.saved().modelPresets[0]).toMatchObject({ name: "Updated fixture", fastMode: true });
      expect(
        value(await h.call("settings.presets.prompt", { id: created.presets[0]!.id })),
      ).toMatchObject({ prompt: "" });
      await h.call("settings.presets.remove", { id: created.presets[0]!.id });
      expect(h.saved().modelPresets).toEqual([]);
      expect(h.saved().defaultModelPresetId).toBeUndefined();
      const labelId = "00000000-0000-4000-8000-000000000020";
      await h.call("settings.labels.update", {
        mutation: { _tag: "AddLabel", label: { id: labelId, name: "Fixture", color: "blue" } },
      });
      await h.call("settings.labels.update", {
        mutation: { _tag: "UpdateLabel", labelId, name: "Renamed fixture", color: "mint" },
      });
      await h.call("settings.labels.update", {
        mutation: { _tag: "MoveLabel", labelId, index: 0 },
      });
      expect(
        Schema.decodeUnknownSync(Schema.Array(Schema.Unknown))(
          value(await h.call("settings.labels.get")),
        )[0],
      ).toMatchObject({ id: labelId, name: "Renamed fixture", color: "mint" });
      await h.call("settings.labels.update", { mutation: { _tag: "DeleteLabel", labelId } });
      expect(h.saved().globalSessionLabels.some((label) => label.id === labelId)).toBe(false);
      await h.call("settings.update", {
        key: "models.utility",
        value: { provider: "fixture", modelId: "utility", thinkingLevel: "off" },
      });
      expect(h.saved().utilityModel?.modelId).toBe("utility");
      await h.call("settings.update", { key: "models.utility", value: null });
      expect(h.saved().utilityModel).toBeUndefined();
      const recallModel = { provider: "fixture", modelId: "utility", thinkingLevel: "low" };
      await h.call("settings.update", { key: "models.memoryRecall", value: recallModel });
      expect(h.saved().memoryRecallModel).toEqual(recallModel);
      expect(h.saved().utilityModel).toBeUndefined();
      expect(value(await h.call("settings.get", { key: "models.memoryRecall" }))).toMatchObject({
        value: recallModel,
      });
      await h.call("settings.update", { key: "models.memoryRecall", value: null });
      expect(h.saved().memoryRecallModel).toBeUndefined();
      const judges: readonly SpeechEndModel[] = [
        { kind: "classifier", provider: "fixture", modelId: "judge" },
        { kind: "chat", provider: "fixture", modelId: "utility", thinkingLevel: "off" },
      ];
      for (const model of judges) {
        await h.call("settings.update", { key: "models.speechEnd", value: model });
        expect(h.saved().speechEndModel).toEqual(model);
        expect(value(await h.call("settings.get", { key: "models.speechEnd" }))).toMatchObject({
          value: model,
        });
      }
      await h.call("settings.update", { key: "models.speechEnd", value: null });
      expect(h.saved().speechEndModel).toBeUndefined();
      await h.call("settings.update", {
        key: "instructions.global",
        value: "  Personal fixture instructions  ",
      });
      expect(h.saved().globalCustomInstructions).toBe("Personal fixture instructions");
      for (const [scope, field] of [
        ["userSessions", "userSessionInstructions"],
        ["delegatedSessions", "delegatedSessionInstructions"],
      ] as const) {
        await h.call("settings.update", { key: `instructions.${scope}`, value: "  Scoped text  " });
        expect(h.saved()[field]).toBe("Scoped text");
        expect(value(await h.call("settings.get", { key: `instructions.${scope}` }))).toMatchObject(
          { value: "Scoped text" },
        );
      }
      await h.call("settings.update", { key: "instructions.durableChats", value: "Durable text" });
      expect(h.saved().cakeChatPreferences?.instructions).toBe("Durable text");
      expect(
        value(await h.call("settings.get", { key: "instructions.durableChats" })),
      ).toMatchObject({ value: "Durable text" });
      expect(h.saved().globalCustomInstructions).toBe("Personal fixture instructions");
      for (const key of Object.keys(defaultCakePrompts())) {
        await h.call("settings.update", {
          key: `prompts.${key}`,
          value: "Customized fixture prompt",
        });
        expect(h.saved().cakePrompts).toHaveProperty(key, "Customized fixture prompt");
        await h.call("settings.update", { key: `prompts.${key}`, value: null });
        expect(h.saved().cakePrompts).toEqual({});
        expect(value(await h.call("settings.get", { key: `prompts.${key}` }))).toMatchObject({
          value: Object.entries(defaultCakePrompts()).find(([name]) => name === key)?.[1],
        });
      }
      expect(h.login).not.toHaveBeenCalled();
    } finally {
      await h.dispose();
    }
  });

  it("keeps MCP scope bound to the caller, masks and preserves secrets, rejects stale revisions, and reloads only the committed scope", async () => {
    const h = await fixture();
    try {
      h.files.set(
        "/backend/agent/mcp.json",
        JSON.stringify({
          mcpServers: {
            docs: {
              url: "https://user:password@example.test/mcp?token=url-secret",
              headers: { Authorization: "header-secret" },
              custom: { keep: true },
            },
          },
        }),
      );
      const backend = Schema.decodeUnknownSync(McpSettingsSnapshot)(
        value(await h.call("settings.mcp.get", { scope: "backend" })),
      );
      expect(JSON.stringify(backend)).not.toContain("header-secret");
      expect(JSON.stringify(backend)).not.toContain("url-secret");
      expect(backend.entries[0]?.config.url).toBe(MCP_STORED_SECRET);
      await h.call("settings.mcp.update", {
        scope: "backend",
        revision: backend.revision,
        name: "docs",
        action: "save",
        config: { ...backend.entries[0]!.config, description: "changed" },
      });
      expect(h.files.get("/backend/agent/mcp.json")).toContain("header-secret");
      expect(
        JSON.parse(h.files.get("/backend/agent/mcp.json") ?? "{}").mcpServers.docs.custom,
      ).toEqual({ keep: true });
      expect(h.reloads).toEqual(["all"]);
      await expect(
        h.call("settings.mcp.update", {
          scope: "backend",
          revision: backend.revision,
          name: "docs",
          action: "disable",
        }),
      ).rejects.toThrow("changed");
      const project = Schema.decodeUnknownSync(McpSettingsSnapshot)(
        value(await h.call("settings.mcp.get", { scope: "project" })),
      );
      await h.call("settings.mcp.update", {
        scope: "project",
        revision: project.revision,
        name: "docs",
        action: "save",
        config: { command: "fixture-server", args: ["--secret", "new-user-value"] },
      });
      expect(h.reloads).toEqual(["all", "/project"]);
      expect(h.files.has("/project/.pi/mcp.json")).toBe(true);
      expect(h.reads).not.toContain("/elsewhere/.pi/mcp.json");
      const latest = Schema.decodeUnknownSync(McpSettingsSnapshot)(
        value(await h.call("settings.mcp.get", { scope: "project" })),
      );
      expect(latest.entries[0]?.overridden).toBe(true);
      expect(latest.entries[1]?.config.args).toEqual([MCP_STORED_SECRET, MCP_STORED_SECRET]);
      await expect(
        h.dispatch("settings.mcp.get", { scope: "project" }, new AbortController().signal, {
          kind: "cake-chat",
          sessionId: "cake",
          title: "Cake",
        }),
      ).rejects.toThrow("calling Project Session");
    } finally {
      await h.dispose();
    }
  });

  it("persists independent non-chat preferences consumed by the native selector, with explicit overrides and no substitution", async () => {
    const h = await fixture();
    try {
      await h.call("settings.update", {
        key: "models.imagePreference",
        value: { provider: "fixture", modelId: "image-a" },
      });
      await h.call("settings.update", {
        key: "models.classifierPreference",
        value: { provider: "fixture", modelId: "classifier-a" },
      });
      type AvailableModels = { [Type in ModelType]: readonly ModelTypeMap[Type][] };
      const available: AvailableModels = {
        chat: [],
        classifier: [],
        image: ["image-a", "image-b"].map((id) => ({
          type: "image",
          provider: "fixture",
          id,
          name: id,
          api: "fixture",
          baseUrl: "https://fixture.invalid",
          input: ["text"],
          output: ["image"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        })),
      };
      const getAvailableOfType: ModelRuntime["getAvailableOfType"] = async <Type extends ModelType>(
        type: Type,
      ) => available[type];
      const native = new CakeOperationRegistry(
        createCakeNonChatModelOperations(() => h.saved().nonChatModelPreferences ?? {}, {
          getAvailableOfType,
        }),
      );
      const select = (input: JsonObject) =>
        native.invoke(
          { command: "models.select-non-chat", input },
          { signal: new AbortController().signal, toolCallId: "native", runtime: {} },
        );
      expect((await select({ type: "image" })).structuredContent).toMatchObject({
        result: { source: "preference", model: { id: "image-a" } },
      });
      expect(
        (await select({ type: "image", requested: { provider: "fixture", modelId: "image-b" } }))
          .structuredContent,
      ).toMatchObject({ result: { source: "requested", model: { id: "image-b" } } });
      await h.call("settings.update", {
        key: "models.imagePreference",
        value: { provider: "fixture", modelId: "missing" },
      });
      await expect(select({ type: "image" })).rejects.toThrow("unavailable");
      await h.call("settings.update", { key: "models.imagePreference", value: null });
      expect(h.saved().nonChatModelPreferences?.classifier?.modelId).toBe("classifier-a");
      expect((await select({ type: "image" })).structuredContent).toMatchObject({
        result: { source: "agent", model: null },
      });
    } finally {
      await h.dispose();
    }
  });

  it("launches only the real native MCP command in an explicitly targeted idle session, not the focused or executing one", async () => {
    const h = await fixture();
    try {
      const session = h.root.root.sessionRegistry.load("calling", "/project");
      session.model.observedSnapshotRevision = 1;
      await expect(
        h.call("settings.mcp.native", { name: "docs", action: "login" }),
      ).rejects.toThrow("unavailable");
      applySnapshot(session.model, {
        ...toSnapshot(session.model),
        commands: [
          Schema.decodeUnknownSync(slashCommandSchema)({
            name: "mcp",
            source: "builtin",
            sourceInfo: {
              path: "builtin:mcp",
              source: "Pi",
              scope: "temporary",
              origin: "top-level",
            },
          }),
        ],
      });
      session.model.streaming = true;
      await expect(
        h.call("settings.mcp.native", { name: "docs", action: "login" }),
      ).rejects.toThrow("idle Project Session");
      expect(h.nativePrompt).not.toHaveBeenCalled();
      session.model.streaming = false;
      const result = await h.root.root.applicationControlStore.invoke(
        {
          name: "settings.mcp.native",
          arguments: { name: "docs", action: "login", sessionId: "calling" },
        },
        { kind: "cake-chat", sessionId: "cake", title: "Cake Chat" },
      );
      expect(result).toMatchObject({
        ok: true,
        value: {
          submitted: true,
          sessionId: "calling",
          authorization: "interactive-not-confirmed",
        },
      });
      expect(h.nativePrompt).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: "calling", text: "/mcp login docs" }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    } finally {
      await h.dispose();
    }
  });

  it("discovers bounded vocabulary controls and forwards revision-safe single-word edits without utility cleanup", async () => {
    let words = emptyVocabulary();
    const boundary = {
      dictation: {
        listVocabulary: vi.fn<Client["dictation"]["listVocabulary"]>(async (input) =>
          listVocabulary(words, input),
        ),
        changeVocabulary: vi.fn<Client["dictation"]["changeVocabulary"]>(async (input) => {
          words = changeVocabulary(words, input, "review-agent");
          return { revision: words.revision };
        }),
      },
    };
    const client = createTestClient(boundary);
    using connection = mount(
      createStore(DesktopConnectionStore, {
        host: { kind: "local" },
        client: () => client,
        connect: async () => {},
      }),
    );
    using origin = createRendererStoreFixture({ client: boundary, desktopConnection: connection });
    const call = (name: string, args: JsonObject = {}) =>
      origin.root.applicationControlStore.invoke({ name, arguments: args });
    expect(
      cakeChatControlTools().some(
        (tool) => tool.command === "settings.dictation.vocabulary.change",
      ),
    ).toBe(true);
    expect(await call("settings.dictation.vocabulary.list", { limit: 1 })).toMatchObject({
      value: { revision: 0, entries: [], nextOffset: null },
    });
    expect(
      await call("settings.dictation.vocabulary.change", {
        action: "add",
        expectedRevision: 0,
        text: "Binks",
        aliases: ["Banks"],
      }),
    ).toMatchObject({ value: { revision: 1 } });
    expect(
      await call("settings.dictation.vocabulary.list", { query: "Banks", limit: 1 }),
    ).toMatchObject({
      value: { entries: [{ id: "review-agent", text: "Binks", aliases: ["Banks"] }] },
    });
    await expect(
      call("settings.dictation.vocabulary.change", {
        action: "remove",
        expectedRevision: 0,
        id: "review-agent",
      }),
    ).rejects.toThrow("Vocabulary changed");
    await expect(call("settings.dictation.vocabulary.list", { limit: 51 })).rejects.toThrow();
    await expect(
      call("settings.dictation.vocabulary.change", {
        action: "add",
        expectedRevision: 1,
        text: "",
        aliases: [],
      }),
    ).rejects.toThrow();
    await call("settings.dictation.vocabulary.change", {
      action: "update",
      expectedRevision: 1,
      id: "review-agent",
      text: "Binx",
      aliases: [],
    });
    await call("settings.dictation.vocabulary.change", {
      action: "remove",
      expectedRevision: 2,
      id: "review-agent",
    });
    expect(words.entries).toEqual([]);
    expect(origin.root.dictationStore.textProcessingMode).toBe("raw");
  });

  it("changes every speech output control through the originating desktop", async () => {
    const completed = async () => {};
    let authority = speechOutputSettings(localSpeechState());
    const select = (selected: string | null) => {
      const own = authority.localModel.voices.find(({ id }) => id === selected);
      authority = {
        ...authority,
        localModel: { ...authority.localModel, voice: own?.id ?? "en_us_Everly" },
        voices: { selected: own ? null : selected, voices: [] },
      };
    };
    const setSpeed = vi.fn<Client["speechOutput"]["setSpeed"]>(completed);
    const removeLocal = vi.fn<Client["speechOutput"]["removeLocal"]>(completed);
    const installLocal = vi.fn<Client["speechOutput"]["installLocal"]>(completed);
    const removeOldDownloads = vi.fn<Client["speechOutput"]["removeOldDownloads"]>(completed);
    const selectVoice = vi.fn<Client["speechOutput"]["selectVoice"]>(async (voice) =>
      select(voice),
    );
    const downloadVoice = vi.fn<Client["speechOutput"]["downloadVoice"]>(completed);
    const removeVoice = vi.fn<Client["speechOutput"]["removeVoice"]>(completed);
    const boundary = {
      desktopHost: { current: async () => ({ kind: "local" as const }) },
      speechOutput: {
        getSettings: async () => authority,
        setSpeed,
        removeLocal,
        removeOldDownloads,
        installLocal,
        selectVoice,
        downloadVoice,
        removeVoice,
      },
    };
    const client = createTestClient(boundary);
    const connection = mount(
      createStore(DesktopConnectionStore, {
        host: { kind: "local" },
        client: () => client,
        connect: async () => {},
      }),
    );
    using origin = createRendererStoreFixture({ client: boundary, desktopConnection: connection });
    const store = origin.root.speechSettingsStore;
    const call = (args: JsonObject) =>
      origin.root.applicationControlStore.invoke({
        name: "settings.speech.update",
        arguments: args,
      });
    await expect(call({ action: "speed", speed: 1.5 })).rejects.toThrow("still loading");
    store.applySettings(authority);
    expect(await call({ action: "enable", enabled: false })).toMatchObject({
      value: {
        enabled: false,
        localModel: {
          model: { engine: "phonon", installed: false },
          voices: [{ id: "en_us_Everly" }, { id: "en_gb_Maeve", group: "British" }, {}],
        },
      },
    });
    await call({ action: "speed", speed: 1.5 });
    expect(setSpeed).toHaveBeenCalledWith(1.5, expect.any(Object));
    await call({ action: "install" });
    expect(installLocal).toHaveBeenCalledTimes(1);
    await call({ action: "remove" });
    expect(removeLocal).toHaveBeenCalledTimes(1);
    await call({ action: "remove-old-downloads" });
    expect(removeOldDownloads).toHaveBeenCalledTimes(1);
    expect(await call({ action: "voice", voice: "en_gb_Maeve" })).toMatchObject({
      value: { localModel: { voice: "en_gb_Maeve" }, voices: { selected: null } },
    });
    expect(selectVoice).toHaveBeenCalledWith("en_gb_Maeve", expect.any(Object));

    const integration = "example.voice/ada";
    // The result shows the change, also before the window has observed it.
    expect(await call({ action: "voice", voice: integration })).toMatchObject({
      value: { voices: { selected: integration } },
    });
    expect(selectVoice).toHaveBeenCalledWith(integration, expect.any(Object));
    await call({ action: "install" });
    expect(downloadVoice).toHaveBeenCalledWith(integration, expect.any(Object));
    await call({ action: "remove-voice", voice: integration });
    expect(removeVoice).toHaveBeenCalledWith(integration, expect.any(Object));
    expect(await call({ action: "voice", voice: null })).toMatchObject({
      value: { voices: { selected: null } },
    });
    expect(selectVoice).toHaveBeenLastCalledWith(null, expect.any(Object));

    installLocal.mockRejectedValueOnce(new Error("Phonon checksum did not match"));
    await expect(call({ action: "install" })).rejects.toThrow("Phonon checksum did not match");
    installLocal.mockImplementationOnce(
      (options) =>
        new Promise((_resolve, reject) =>
          options?.signal?.addEventListener("abort", () => reject(new Error("Cancelled"))),
        ),
    );
    const install = call({ action: "install" });
    await vi.waitFor(() => expect(store.installing).toBe(true));
    await expect(call({ action: "remove" })).rejects.toThrow("busy");
    await call({ action: "cancel-install" });
    await install;
    expect(store.installing).toBe(false);
    expect(removeLocal).toHaveBeenCalledTimes(1);
  });

  it("targets native settings at the originating desktop and reuses its single-flight sharing and dictation controls", async () => {
    const select = vi.fn<Client["desktopHost"]["select"]>(async () => true);
    const release = vi.fn<Client["dictation"]["release"]>(async () => {});
    const setModelPath = vi.fn<Client["dictation"]["setModelPath"]>(async () => {});
    let completeSharing: (state: DesktopSharingState) => void = () => {};
    const sharingPending = new Promise<DesktopSharingState>((resolve) => {
      completeSharing = resolve;
    });
    let sharingStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      sharingStarted = resolve;
    });
    const configure = vi.fn<Client["desktopSharing"]["configure"]>(async () => {
      sharingStarted();
      return sharingPending;
    });
    const boundary = {
      electron: {
        configureScreenCapture: vi.fn<Client["electron"]["configureScreenCapture"]>(async () => {}),
      },
      desktopHost: { current: async () => ({ kind: "local" as const }), select },
      desktopSharing: { configure },
      dictation: {
        release,
        setModelPath,
        listVoices: async () => ({ voices: [{ id: "me", name: "Private" }] }),
        selectVoices: vi.fn<Client["dictation"]["selectVoices"]>(async ({ selection }) => ({
          selection,
          voices: [{ id: "me", name: "Private" }],
        })),
      },
    };
    const client = createTestClient(boundary);
    const connection = mount(
      createStore(DesktopConnectionStore, {
        host: { kind: "local" },
        client: () => client,
        connect: async () => {},
      }),
    );
    const origin = createRendererStoreFixture({ client: boundary, desktopConnection: connection });
    const otherWindow = createRendererStoreFixture();
    const call = (name: string, argumentsValue: JsonObject = {}) =>
      origin.root.applicationControlStore.invoke({ name, arguments: argumentsValue });
    try {
      expect(await call("settings.desktop.get")).toMatchObject({
        value: {
          host: { kind: "local" },
          connected: true,
          sharing: null,
          autoPlaceTalkAndDraw: true,
        },
      });
      await call("settings.desktop.screen-capture", { autoPlaceTalkAndDraw: false });
      expect(boundary.electron.configureScreenCapture).toHaveBeenCalledWith(
        expect.objectContaining({ autoPlaceTalkAndDraw: false }),
        expect.anything(),
      );
      expect(await call("settings.desktop.get")).toMatchObject({
        value: { autoPlaceTalkAndDraw: false },
      });
      await expect(
        otherWindow.root.applicationControlStore.invoke({
          name: "settings.desktop.select-host",
          arguments: { kind: "local" },
        }),
      ).rejects.toThrow("originating Cake desktop");
      await call("settings.desktop.select-host", {
        kind: "remote",
        url: "http://example.test:4317/",
      });
      expect(select).toHaveBeenCalledWith(
        { kind: "remote", url: "ws://example.test:4317/rpc" },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      const sharing = origin.root.settingsStore.desktopSharing;
      sharing.apply({
        status: "disabled",
        bind: "127.0.0.1",
        port: 4317,
        preferences: { bind: "127.0.0.1", port: 4317 },
      });
      const passkeys = {
        passkeys: [
          {
            id: "phone",
            name: "iPhone",
            origin: "https://laptop.tailnet.ts.net",
            addedAt: 1,
            works: false,
          },
        ],
        unreadable: false,
      };
      sharing.passkeys.apply(passkeys);
      expect(await call("settings.desktop.get")).toMatchObject({ value: { passkeys } });
      const enable = call("settings.desktop.sharing", {
        enabled: true,
        bind: "127.0.0.1",
        port: 4317,
      });
      await started;
      expect(sharing.busy).toBe(true);
      await expect(
        call("settings.desktop.sharing", {
          enabled: false,
          bind: "127.0.0.1",
          port: 4317,
        }),
      ).rejects.toThrow("already changing");
      expect(configure).toHaveBeenCalledTimes(1);
      completeSharing({
        status: "serving",
        bind: "127.0.0.1",
        port: 4317,
        preferences: { bind: "127.0.0.1", port: 4317 },
      });
      expect(await enable).toMatchObject({ value: { status: "serving" } });
      expect(sharing.busy).toBe(false);
      sharing.apply({
        status: "serving",
        bind: "127.0.0.1",
        port: 4317,
        preferences: { bind: "127.0.0.1", port: 4317 },
      });
      await expect(
        call("settings.desktop.sharing", {
          enabled: true,
          bind: "127.0.0.1",
          port: 4400,
        }),
      ).rejects.toThrow("Disable desktop sharing");
      await expect(
        call("settings.dictation.update", { action: "enable", enabled: true }),
      ).rejects.toThrow("supported desktop");
      await call("settings.dictation.update", {
        action: "model-path",
        path: "/validated-native-model",
      });
      expect(release).toHaveBeenCalledTimes(1);
      expect(setModelPath).toHaveBeenCalledWith(
        "/validated-native-model",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      origin.root.speechSettingsStore.applySettings(
        speechOutputSettings(localSpeechState({ speed: 1.1 })),
      );
      expect(await call("settings.speech.get")).toMatchObject({
        value: { speed: 1.1, voice: { id: "en_us_Everly", name: "Everly" }, enabled: true },
      });
      await expect(
        otherWindow.root.applicationControlStore.invoke({
          name: "settings.speech.get",
          arguments: {},
        }),
      ).rejects.toThrow("originating Cake desktop");
      origin.root.dictationStore.devices = [{ id: "origin-microphone", label: "Origin" }];
      await call("settings.dictation.update", {
        action: "microphone",
        deviceId: "origin-microphone",
      });
      expect(Object.keys(SpeechInputPreferencesView.fields).sort()).toEqual(
        Object.keys(defaultSpeechInputPreferences).sort(),
      );
      expect(await call("settings.dictation.get")).toMatchObject({
        value: {
          speechInput: { ...defaultSpeechInputPreferences, dictationVoiceIds: [] },
          enrolledVoiceIds: ["me"],
        },
      });
      origin.root.dictationStore.busy = true;
      origin.root.dictationStore.error = "Native model unavailable";
      await call("settings.dictation.update", { action: "voices", voiceIds: ["me"] });
      expect(await call("settings.dictation.get")).toMatchObject({
        value: { speechInput: { dictationVoiceIds: ["me"] } },
      });
      expect(otherWindow.root.speechInputSettingsStore.values.dictationVoiceIds).toBeNull();
      await expect(
        call("settings.dictation.update", {
          action: "voices",
          voiceIds: ["00000000-0000-4000-8000-000000000001"],
        }),
      ).rejects.toThrow("enrolled voice IDs");
      expect(origin.root.speechInputSettingsStore.values.dictationVoiceIds).toEqual(["me"]);
      await call("settings.dictation.update", {
        action: "voice-submit",
        enabled: true,
        phrase: "  Over and out.  ",
      });
      expect(origin.root.speechInputSettingsStore.values).toMatchObject({
        dictationVoiceSend: true,
        dictationSendPhrase: "  Over and out.  ",
      });
      for (const control of speechInputControls) {
        await call("settings.dictation.update", {
          action: "speech-input-number",
          key: control.key,
          value: 999,
        });
        otherWindow.root.speechInputSettingsStore.setNumber(control.key, 999);
        expect(origin.root.speechInputSettingsStore.values[control.key]).toBe(
          otherWindow.root.speechInputSettingsStore.values[control.key],
        );
      }
      await call("settings.dictation.update", { action: "short-commands", enabled: false });
      expect(
        await call("settings.dictation.update", { action: "interruptions", enabled: false }),
      ).toMatchObject({ value: { speechInput: { interruptions: false } } });
      expect(otherWindow.root.speechInputSettingsStore.values.interruptions).toBe(true);
      await call("settings.dictation.update", {
        action: "discard-filter-add",
        filter: { text: "Yeah.", matchCase: true },
      });
      expect(await call("settings.dictation.get")).toMatchObject({
        value: { speechInput: { dictationDiscardFilters: [{ text: "Yeah.", matchCase: true }] } },
      });
      await call("settings.dictation.update", {
        action: "discard-filter-edit",
        index: 0,
        filter: { text: "No thanks.", matchCase: false },
      });
      await call("settings.dictation.update", {
        action: "discard-filter-add",
        filter: { text: "Temporary", matchCase: true },
      });
      await call("settings.dictation.update", { action: "discard-filter-remove", index: 1 });
      expect(origin.root.speechInputSettingsStore.values.dictationDiscardFilters).toEqual([
        { text: "No thanks.", matchCase: false },
      ]);
      await expect(
        call("settings.dictation.update", {
          action: "discard-filter-add",
          filter: { text: "...", matchCase: true },
        }),
      ).rejects.toThrow();
      await expect(
        call("settings.dictation.update", {
          action: "discard-filter-edit",
          index: 9,
          filter: { text: "Valid", matchCase: true },
        }),
      ).rejects.toThrow("no longer exists");
      using restored = createRendererStoreFixture({ snapshot: toSnapshot(origin.root) });
      expect(restored.root.speechInputSettingsStore.values).toEqual(
        origin.root.speechInputSettingsStore.values,
      );
      expect(await call("settings.dictation.get")).toMatchObject({
        value: { speechInput: origin.root.speechInputSettingsStore.values },
      });
      await expect(
        call("settings.dictation.update", {
          action: "speech-input-number",
          key: "speechStartThreshold",
          value: "loud",
        }),
      ).rejects.toThrow();
      await call("settings.dictation.update", { action: "voices", voiceIds: [] });
      await call("settings.dictation.update", { action: "reset-speech-input" });
      expect(origin.root.speechInputSettingsStore.values).toEqual({
        ...defaultSpeechInputPreferences,
        dictationVoiceIds: [],
      });
      await call("settings.dictation.update", { action: "processing", mode: "utility" });
      expect(origin.root.dictationStore.textProcessingMode).toBe("utility");
      expect(origin.root.dictationStore.error).toBe("Native model unavailable");
      origin.root.dictationStore.busy = false;
      expect(origin.root.dictationStore.deviceId).toBe("origin-microphone");
      expect(otherWindow.root.dictationStore.deviceId).toBe("");
      await expect(
        call("settings.dictation.update", { action: "microphone", deviceId: "unknown" }),
      ).rejects.toThrow("listed device");
    } finally {
      completeSharing({
        status: "disabled",
        bind: "127.0.0.1",
        port: 4317,
        preferences: { bind: "127.0.0.1", port: 4317 },
      });
      origin[Symbol.dispose]();
      otherWindow[Symbol.dispose]();
      connection[Symbol.dispose]();
    }
  });

  it("launches the existing interactive provider flow, never reports cancelled authorization, and aborts before dispatch", async () => {
    const h = await fixture();
    try {
      let finish: (error?: Error) => void = () => {};
      const pending = new Promise<void>((resolve, reject) => {
        finish = (error) => (error ? reject(error) : resolve());
      });
      let started: () => void = () => {};
      const interactionStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      h.login.mockImplementationOnce(async () => {
        started();
        return pending;
      });
      let settled = false;
      const attempt = h
        .call("settings.providers.login", { provider: "fixture", authType: "oauth" })
        .finally(() => {
          settled = true;
        });
      await interactionStarted;
      expect(h.login).toHaveBeenCalledWith(
        { provider: "fixture", authType: "oauth" },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(settled).toBe(false);
      finish(new Error("Authentication cancelled"));
      await expect(attempt).rejects.toThrow("cancelled");
      const controller = new AbortController();
      controller.abort();
      const calls = h.dispatch.mock.calls.length;
      await expect(
        h.call("settings.update", { key: "pi.autoCompact", value: false }, controller.signal),
      ).rejects.toThrow();
      expect(h.dispatch).toHaveBeenCalledTimes(calls);
      await expect(h.call("settings.desktop.get")).rejects.toThrow("originating Cake desktop");
      await expect(
        h.call("settings.desktop.screen-capture", { autoPlaceTalkAndDraw: true }),
      ).rejects.toThrow("originating Cake desktop");
      await expect(h.call("settings.dictation.get")).rejects.toThrow("originating Cake desktop");
      expect(() =>
        Schema.decodeUnknownSync(AgentSettingsInvocation)(
          {
            name: "settings.providers.login",
            arguments: { provider: "fixture", authType: "oauth", credential: "secret" },
          },
          { onExcessProperty: "error" },
        ),
      ).toThrow();
    } finally {
      await h.dispose();
    }
  });
});
