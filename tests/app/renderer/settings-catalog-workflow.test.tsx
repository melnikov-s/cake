/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { Effect, Fiber, FileSystem, Layer, ManagedRuntime, Schema, Stream } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApplicationState as ApplicationStateSchema,
  defaultApplicationState,
  type ApplicationState as ApplicationValue,
} from "../../../src/contracts/application/application-data";
import { AgentSettingsInvocation } from "../../../src/contracts/application/agent-settings-schema";
import {
  settingsCatalog,
  settingsCategories,
} from "../../../src/contracts/application/settings-catalog";
import { resourceAlertsText } from "../../../src/contracts/application/resource-use";
import { keepAwakeText } from "../../../src/contracts/application/keep-awake";
import type { CakeEvent } from "../../../src/contracts/application/cake-rpc-contract";
import type { JsonObject } from "../../../src/contracts/serialization/json-contract";
import * as application from "../../../src/domain/application/application";
import * as browserPreferences from "../../../src/domain/browser/browserPreferences";
import * as backendSettings from "../../../src/domain/application/agentSettings";
import { createCakeSettingsOperations } from "../../../src/domain/application/cake-settings-operations";
import { withChatContextLimit } from "../../../src/domain/cake-chats/cake-chat-context-limit-setting";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { SettingsDictationSection } from "../../../src/renderer/components/settings-dictation-section";
import { SettingsCakeChatSection } from "../../../src/renderer/components/settings-cake-chat-section";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { makePiSettingsLayer } from "../../../src/services/pi/PiSettings";
import { mergePiDocumentSetting } from "../../../src/services/pi/live/PiSettingsLive";
import { McpSettings } from "../../../src/services/pi/McpSettings";
import { DiskWrites } from "../../../src/services/diagnostics/DiskWrites";
import { AbandonedHelpers } from "../../../src/services/diagnostics/AbandonedHelpers";
import { Freezes } from "../../../src/services/diagnostics/Freezes";
import { NetworkUse } from "../../../src/services/diagnostics/NetworkUse";
import { ProcessUse } from "../../../src/services/diagnostics/ProcessUse";
import { ResourceIncidents } from "../../../src/services/diagnostics/ResourceIncidents";
import { WidgetPackages } from "../../../src/services/widgets/WidgetPackages";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import { modelPresetPromptsTestLayer } from "../helpers/modelPresetPrompts";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeClientEvents } from "../../helpers/fakes/clientEvents";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { fakeProjectAccess } from "../../helpers/fakes/projectAccess";

afterEach(cleanup);

/** Real application state, Pi settings manager and renderer Settings Stores; only disk is faked. */
async function fixture() {
  let saved: ApplicationValue = defaultApplicationState();
  let document = "{}";
  const reloads: string[] = [];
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
  // Assigned once the renderer root exists; mirrors application-events' pi-settings-changed.
  let onEvent: (event: CakeEvent) => void = () => undefined;
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      modelPresetPromptsTestLayer,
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
      fakeClientEvents({ sendTo: () => false, broadcast: (event) => onEvent(event) }),
      fakeCakeSessionRuntimes({
        reloadAll: () => Effect.sync(() => void reloads.push("all")),
      }),
      // Not used by catalog settings; present because the settings dispatcher can reach them.
      fakePiModels(),
      fakeProjectAccess(),
      Layer.mock(McpSettings, {}),
      Layer.mock(WidgetPackages, { directory: "/backend/widget-packages" }),
      Layer.mock(DiskWrites, {}),
      Layer.mock(AbandonedHelpers, {}),
      Layer.mock(Freezes, {}),
      Layer.mock(NetworkUse, {}),
      Layer.mock(ProcessUse, {}),
      Layer.mock(ResourceIncidents, {}),
      FileSystem.layerNoop({}),
    ),
  );
  await runtime.runPromise(Effect.flatMap(ApplicationState, (owner) => owner.initialize()));
  const root = createRendererStoreFixture({
    client: {
      dictation: { listVoices: async () => ({ voices: [] }) },
      workspaces: {
        setPostProcessPromptsOnSend: (enabled, options) =>
          runtime.runPromise(application.setPostProcessPromptsOnSend(enabled), options),
        changeBrowserPreferences: (change, options) =>
          runtime.runPromise(browserPreferences.change(change), options),
        setResourceAlerts: (enabled, options) =>
          runtime.runPromise(application.setResourceAlerts(enabled), options),
        setKeepAwakeWhileAgentsWork: (enabled, options) =>
          runtime.runPromise(application.setKeepAwakeWhileAgentsWork(enabled), options),
        setDictationCleanupMinimumCharacters: (minimum, options) =>
          runtime.runPromise(application.setDictationCleanupMinimumCharacters(minimum), options),
        setCakeChatPreferences: (preferences, options) =>
          runtime.runPromise(application.setCakeChatPreferences(preferences), options),
        setMergeQueueModel: (choice, options) =>
          runtime.runPromise(application.setMergeQueueModel(choice), options),
      },
    },
  });
  const settings = root.root.settingsStore;
  onEvent = (event) => {
    if (event.type === "pi-settings-changed") settings.providers.piSettings = event.settings;
  };
  // The window observes main-owned application state exactly as the real observer does.
  const observation = runtime.runFork(
    Effect.flatMap(ApplicationState, (owner) =>
      Stream.runForEach(owner.changes(), (projection) =>
        Effect.sync(() => settings.applyApplicationState(projection.revision, projection.state)),
      ),
    ),
  );
  const dispatch = (command: string, input: JsonObject) =>
    runtime.runPromise(
      Schema.decodeUnknownEffect(AgentSettingsInvocation)(
        { name: command, arguments: input },
        { onExcessProperty: "error" },
      ).pipe(
        Effect.flatMap((invocation) =>
          backendSettings.invoke(invocation, { kind: "cake-chat", workingDirectory: "/home" }),
        ),
      ),
    );
  const registry = new CakeOperationRegistry(createCakeSettingsOperations(dispatch));
  const call = async (command: string, input: JsonObject = {}) =>
    Schema.decodeUnknownSync(Schema.Struct({ result: Schema.Struct({ value: Schema.Unknown }) }))(
      (
        await registry.invoke(
          { command, input },
          { signal: new AbortController().signal, toolCallId: "catalog", runtime: {} },
        )
      ).structuredContent,
    ).result.value;
  return {
    registry,
    call,
    settings,
    manager,
    reloads,
    saved: () => saved,
    document: () => JSON.parse(document),
    async [Symbol.asyncDispose]() {
      root[Symbol.dispose]();
      await runtime.runPromise(Fiber.interrupt(observation));
      await runtime.dispose();
    },
  };
}

const Overview = Schema.Struct({
  categories: Schema.Array(
    Schema.Struct({ category: Schema.String, settings: Schema.Int, changed: Schema.Int }),
  ),
  elsewhere: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  notAgentWritable: Schema.String,
});
const Rows = Schema.Struct({
  elsewhere: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  settings: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      value: Schema.Unknown,
      default: Schema.optionalKey(Schema.Unknown),
      type: Schema.String,
    }),
  ),
});

describe("settings catalog through the cake tool", () => {
  it("projects the app-wide Recents limit from the settings tool", async () => {
    await using h = await fixture();
    const key = "appearance.leftToolbar.recentCount";
    expect(await h.call("settings.get", { key })).toMatchObject({ value: 5, default: 5 });
    await h.call("settings.update", { key, value: 0 });
    expect(h.saved().leftToolbar?.recentCount).toBe(0);
    await waitFor(() => expect(h.settings.appearance.leftToolbar.preferences.recentCount).toBe(0));
  });
  it("finds the prompt switch in Prompts and shares changes between tools and Settings", async () => {
    await using h = await fixture();
    const key = "prompts.postProcessOnSend";
    const title = "Post-process prompts on send";
    expect(await h.call("settings.get", { key })).toMatchObject({ value: false, default: false });
    h.settings.selectPage("voice");
    render(<SettingsPage settings={h.settings} />);
    expect(screen.queryByRole("switch", { name: title })).toBeNull();
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), title);
    await user.click(screen.getByRole("button", { name: title }));
    const toggle = screen.getByRole("switch", { name: title });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await h.call("settings.update", { key, value: true });
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(h.saved().postProcessPromptsOnSend).toBe(true);
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(await h.call("settings.get", { key })).toMatchObject({ value: false, default: false });
  });

  it("keeps the Mac awake by default, and shares the switch between tools and Settings", async () => {
    await using h = await fixture();
    const key = "execution.keepAwakeWhileAgentsWork";
    const { keepAwakeWhileAgentsWork: _, ...older } = defaultApplicationState();
    expect(Schema.decodeUnknownSync(ApplicationStateSchema)(older).keepAwakeWhileAgentsWork).toBe(
      true,
    );
    expect(await h.call("settings.get", { key })).toMatchObject({
      value: true,
      default: true,
      description: expect.stringContaining("Closing the lid still puts a MacBook to sleep"),
    });
    render(<SettingsPage settings={h.settings} />);
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "battery");
    await user.click(screen.getByRole("button", { name: keepAwakeText.label }));
    const toggle = screen.getByRole("switch", { name: keepAwakeText.label });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await h.call("settings.update", { key, value: false });
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(h.saved().keepAwakeWhileAgentsWork).toBe(false);
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(await h.call("settings.get", { key })).toMatchObject({ value: true });
    await expect(h.call("settings.update", { key, value: "off" })).rejects.toThrow();
  });

  it("shares the browser home page and favorites between tools, Settings and open windows", async () => {
    await using h = await fixture();
    const home = "browser.homePage";
    const favorites = "browser.favorites";
    expect(await h.call("settings.get", { key: home })).toMatchObject({ value: "", default: "" });
    expect(await h.call("settings.get", { key: favorites })).toMatchObject({ value: [] });
    render(<SettingsPage settings={h.settings} />);
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "favorites");
    await user.click(screen.getByRole("button", { name: "Home page" }));
    const input = screen.getByRole("textbox", { name: "Home page" });
    await h.call("settings.update", { key: home, value: "https://tool.example/" });
    await waitFor(() => expect(input).toHaveProperty("value", "https://tool.example/"));

    await user.clear(input);
    await user.type(input, "javascript:alert(1){Enter}");
    expect(screen.getByRole("alert").textContent).toBe(
      "The browser cannot open javascript: links.",
    );
    expect(h.saved().browserHomeUrl).toBe("https://tool.example/");
    await user.clear(input);
    await user.type(input, "localhost:3000{Enter}");
    await waitFor(() => expect(h.saved().browserHomeUrl).toBe("localhost:3000"));
    expect(await h.call("settings.get", { key: home })).toMatchObject({ value: "localhost:3000" });

    const value = [{ name: "Excalidraw", url: "https://excalidraw.com/" }];
    await h.call("settings.update", { key: favorites, value });
    await waitFor(() => expect(h.settings.browser.favorites).toEqual(value));
    expect(await h.call("settings.get", { key: favorites })).toMatchObject({ value });
    for (const invalid of [
      [{ name: "", url: "https://excalidraw.com/" }],
      [{ name: "Script", url: "javascript:alert(1)" }],
      [...value, { name: "Again", url: "https://excalidraw.com" }],
    ])
      await expect(h.call("settings.update", { key: favorites, value: invalid })).rejects.toThrow();
    await expect(h.call("settings.update", { key: home, value: "foo://bar" })).rejects.toThrow();
    expect(h.saved()).toMatchObject({ browserFavorites: value, browserHomeUrl: "localhost:3000" });
  });

  it("alerts about resource use by default, and shares the switch between tools and Settings", async () => {
    await using h = await fixture();
    const key = "execution.resourceAlerts";
    const { resourceAlerts: _, ...older } = defaultApplicationState();
    expect(Schema.decodeUnknownSync(ApplicationStateSchema)(older).resourceAlerts).toBe(true);
    expect(await h.call("settings.get", { key })).toMatchObject({ value: true, default: true });
    render(<SettingsPage settings={h.settings} />);
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "guard rails");
    await user.click(screen.getByRole("button", { name: resourceAlertsText.label }));
    const toggle = screen.getByRole("switch", { name: resourceAlertsText.label });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(h.saved().resourceAlerts).toBe(false);
    expect(await h.call("settings.get", { key })).toMatchObject({ value: false });
    await h.call("settings.update", { key, value: true });
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  });

  it("shares the cleanup minimum between tools, UI and persistence without changing the prompt", async () => {
    await using h = await fixture();
    expect(
      await h.call("settings.get", { key: "dictation.cleanupMinimumCharacters" }),
    ).toMatchObject({
      value: 280,
      default: 280,
    });
    await h.call("settings.update", {
      key: "prompts.dictationCleanup",
      value: "Keep my custom prompt.",
    });
    render(
      <SettingsDictationSection
        store={h.settings.dictation}
        prompts={h.settings.cakePrompts}
        cleanup={h.settings.speechCleanup}
      />,
    );
    const input = screen.getByRole("spinbutton", {
      name: "Minimum characters for speech cleanup",
    });
    expect((input as HTMLInputElement).value).toBe("280");
    await h.call("settings.update", { key: "dictation.cleanupMinimumCharacters", value: 500 });
    await waitFor(() => expect((input as HTMLInputElement).value).toBe("500"));
    const user = userEvent.setup();
    await user.clear(input);
    expect(screen.getByRole("alert").textContent).toContain("nonnegative whole number");
    await user.type(input, "-1");
    expect(h.saved().dictationCleanupMinimumCharacters).toBe(500);
    await user.clear(input);
    await user.type(input, "1.5");
    await user.tab();
    await waitFor(() => expect((input as HTMLInputElement).value).toBe("1"));
    await user.clear(input);
    await user.type(input, "0");
    await user.tab();
    await waitFor(() => expect(h.saved().dictationCleanupMinimumCharacters).toBe(0));
    expect(h.saved().cakePrompts.dictationCleanup).toBe("Keep my custom prompt.");
    expect(screen.getByText(/Spaces count/)).toBeDefined();
  });

  it("discloses progressively: categories first, then one category's compact rows", async () => {
    await using h = await fixture();
    await h.call("settings.update", {
      key: "instructions.global",
      value: "Prefer tests. ".repeat(40),
    });

    const overview = Schema.decodeUnknownSync(Overview)(await h.call("settings.list"));
    expect(overview.categories).toContainEqual({ category: "Cake Chat", settings: 2, changed: 0 });
    expect(overview.categories).toContainEqual({
      category: "Instructions & prompts",
      settings: 13,
      changed: 1,
    });
    expect(overview.categories.map(({ category, settings }) => ({ category, settings }))).toEqual(
      settingsCategories.map((category) => ({
        category,
        settings: settingsCatalog.filter((setting) => setting.category === category).length,
      })),
    );
    expect(overview.elsewhere.map(([area]) => area).join("\n")).toContain("Provider accounts");
    expect(overview.notAgentWritable).toContain("API keys");

    // The model sees compact tab-separated text, not pretty-printed JSON.
    const text = (
      await h.registry.invoke(
        { command: "settings.list", input: {} },
        { signal: new AbortController().signal, toolCallId: "text", runtime: {} },
      )
    ).text;
    const lines = text.split("\n");
    expect(lines[0]).toContain(`${settingsCategories.length} categories.`);
    expect(lines[1]).toBe("category\tsettings\tchanged");
    expect(lines.slice(2, 2 + overview.categories.length).map((line) => line.split("\t"))).toEqual(
      overview.categories.map(({ category, settings, changed }) => [
        category,
        String(settings),
        String(changed),
      ]),
    );
    // One row per category/dedicated area, not a dump of keys, descriptions or setting values.
    expect(lines).toHaveLength(overview.categories.length + overview.elsewhere.length + 4);
    expect(text).not.toContain("instructions.global");
    expect(text).not.toContain("Prefer tests.");

    const dictation = Schema.decodeUnknownSync(Rows)(
      await h.call("settings.list", { query: "dictation" }),
    );
    expect(dictation.elsewhere).toContainEqual([
      "Dictation discard filters, voice submission, phrase, speech-input tuning",
      "settings.dictation.get/update",
    ]);
    const dictationText = (
      await h.registry.invoke(
        { command: "settings.list", input: { query: "dictation" } },
        { signal: new AbortController().signal, toolCallId: "dictation-discovery", runtime: {} },
      )
    ).text;
    expect(dictationText).toContain("settings.dictation.get/update");

    const chat = Schema.decodeUnknownSync(Rows)(
      await h.call("settings.list", { category: "Cake Chat" }),
    );
    expect(chat.settings.map((setting) => setting.key)).toEqual([
      "cakeChat.contextLimitTokens",
      "cakeChat.subagentDefaultModel",
    ]);
    // Unchanged settings omit their default.
    expect(chat.settings[0]).toEqual({
      key: "cakeChat.contextLimitTokens",
      value: 300_000,
      type: "32000|64000|128000|200000|300000|500000|1000000",
    });

    const prompts = Schema.decodeUnknownSync(Rows)(
      await h.call("settings.list", { category: "Instructions & prompts" }),
    );
    const instructions = prompts.settings.find((setting) => setting.key === "instructions.global");
    // Changed settings show their default; long text is previewed.
    expect(instructions).toMatchObject({ default: "" });
    expect(instructions?.value).toEqual(expect.stringContaining("… (559 chars)"));

    const search = Schema.decodeUnknownSync(Rows)(
      await h.call("settings.list", { query: "context" }),
    );
    expect(search.settings.map((setting) => setting.key)).toContain("cakeChat.contextLimitTokens");
    expect(search.settings.map((setting) => setting.key)).not.toContain("pi.transport");
  });

  it("gets one setting with description, type, full value and default", async () => {
    await using h = await fixture();
    expect(await h.call("settings.get", { key: "cakeChat.contextLimitTokens" })).toEqual({
      key: "cakeChat.contextLimitTokens",
      category: "Cake Chat",
      label: "Active context limit",
      description: expect.stringContaining("model window"),
      type: "32000|64000|128000|200000|300000|500000|1000000",
      value: 300_000,
      default: 300_000,
      effective: { configuredLimitTokens: 300_000 },
    });
    // effective appears only when it says more than the value.
    expect(await h.call("settings.get", { key: "pi.transport" })).not.toHaveProperty("effective");
    expect(await h.call("settings.get", { key: "pi.transport" })).toMatchObject({
      type: "sse|websocket|websocket-cached|auto",
      value: "auto",
      default: "auto",
    });
  });

  it("raises the context limit live: store, renderer Settings UI and a later UI edit all agree", async () => {
    await using h = await fixture();
    render(<SettingsCakeChatSection settings={h.settings} />);
    const limit = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Cake Chat active context limit",
    });
    expect(limit.value).toBe("300000");

    expect(
      await h.call("settings.update", { key: "cakeChat.contextLimitTokens", value: 500_000 }),
    ).toEqual({
      key: "cakeChat.contextLimitTokens",
      label: "Active context limit",
      previous: 300_000,
      value: 500_000,
      effective: { configuredLimitTokens: 500_000 },
    });
    expect(h.saved().cakeChatPreferences?.contextLimitTokens).toBe(500_000);
    await waitFor(() => expect(limit.value).toBe("500000"));

    await userEvent.setup().selectOptions(limit, "64000");
    await waitFor(() => expect(h.saved().cakeChatPreferences?.contextLimitTokens).toBe(64_000));
  });

  it("updates Pi, model-choice, prompt and instruction settings through their own authorities", async () => {
    await using h = await fixture();
    expect(await h.call("settings.update", { key: "pi.autoCompact", value: false })).toEqual({
      key: "pi.autoCompact",
      label: "Auto-compact",
      previous: true,
      value: false,
    });
    expect(h.manager.getCompactionEnabled()).toBe(false);
    expect(h.reloads).toEqual(["all"]);
    expect(h.settings.providers.piSettings?.autoCompact).toBe(false);

    await h.call("settings.update", { key: "pi.codemodeInlineBudget", value: 500 });
    expect(h.document()).toMatchObject({ codemode: { inlineBudget: 500 } });

    // Compaction token values: read Pi's default, write next to the stored toggle.
    expect(await h.call("settings.get", { key: "pi.compactionReserveTokens" })).toMatchObject({
      category: "Agent",
      value: 16_384,
      default: 16_384,
    });
    expect(
      await h.call("settings.update", { key: "pi.compactionReserveTokens", value: 30_000 }),
    ).toMatchObject({ previous: 16_384, value: 30_000 });
    await h.call("settings.update", { key: "pi.compactionKeepRecentTokens", value: 8_000 });
    expect(h.document()).toMatchObject({
      compaction: { enabled: false, reserveTokens: 30_000, keepRecentTokens: 8_000 },
    });
    expect(h.manager.getCompactionSettings()).toEqual({
      enabled: false,
      reserveTokens: 30_000,
      keepRecentTokens: 8_000,
    });
    expect(h.settings.providers.piSettings).toMatchObject({
      autoCompact: false,
      compactionReserveTokens: 30_000,
      compactionKeepRecentTokens: 8_000,
    });
    await expect(h.call("settings.get", { key: "pi.defaultModel" })).rejects.toThrow(
      /Unknown setting/,
    );
    await expect(h.call("settings.get", { key: "pi.defaultThinkingLevel" })).rejects.toThrow(
      /Unknown setting/,
    );

    await h.call("settings.update", {
      key: "cakeChat.subagentDefaultModel",
      value: { source: "default" },
    });
    expect(h.saved().cakeChatPreferences?.subagentDefaultModel).toEqual({ source: "default" });
    // Choosing the default source stores nothing, matching the Settings control.
    await h.call("settings.update", {
      key: "cakeChat.subagentDefaultModel",
      value: { source: "inherit" },
    });
    expect(h.saved().cakeChatPreferences).not.toHaveProperty("subagentDefaultModel");

    await h.call("settings.update", { key: "prompts.worktreeCommit", value: "Commit first." });
    expect(h.saved().cakePrompts).toMatchObject({ worktreeCommit: "Commit first." });
    const reset = await h.call("settings.update", { key: "prompts.worktreeCommit", value: null });
    expect(reset).toMatchObject({ previous: "Commit first." });
    expect(h.saved().cakePrompts).not.toHaveProperty("worktreeCommit");

    await h.call("settings.update", { key: "instructions.global", value: "  Be brief.  " });
    expect(await h.call("settings.get", { key: "instructions.global" })).toMatchObject({
      value: "Be brief.",
    });
  });

  it("shares the merge queue model between tools and Settings, with the same checks", async () => {
    await using h = await fixture();
    const key = "models.mergeQueue";
    const standard = { source: "default" };
    expect(await h.call("settings.get", { key })).toMatchObject({
      value: standard,
      default: standard,
    });
    using _view = unmountOnDispose(render(<SettingsPage settings={h.settings} />));
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "failed check");
    await user.click(screen.getByRole("button", { name: "Merge queue model" }));
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Merge queue model" });
    const chosen = () => select.selectedOptions[0]?.textContent;
    // Says what happens without a choice.
    expect(chosen()).toBe("Default preset (default)");
    expect(within(select).queryByRole("option", { name: /Inherit/ })).toBeNull();
    const utility = () =>
      within(select).getByRole<HTMLOptionElement>("option", { name: /Utility/ });
    expect(utility().disabled).toBe(true);
    const refused: JsonObject[] = [
      { source: "utility" },
      { source: "inherit" },
      { source: "preset", presetId: "00000000-0000-4000-8000-000000000001" },
    ];
    for (const value of [...refused, null])
      await expect(h.call("settings.update", { key, value })).rejects.toThrow();
    expect(h.saved()).not.toHaveProperty("mergeQueueModel");

    await h.call("settings.update", {
      key: "models.utility",
      value: { provider: "fixture", modelId: "small", thinkingLevel: "off" },
    });
    await waitFor(() => expect(utility().disabled).toBe(false));
    await user.selectOptions(select, "utility");
    await waitFor(() => expect(h.saved().mergeQueueModel).toEqual({ source: "utility" }));
    expect(await h.call("settings.get", { key })).toMatchObject({ value: { source: "utility" } });

    const model = {
      provider: "fixture",
      modelId: "careful",
      thinkingLevel: "high",
      fastMode: false,
    };
    await h.call("settings.update", { key, value: { source: "model", model } });
    await waitFor(() => expect(chosen()).toBe("Specific model…"));
    expect(h.saved().mergeQueueModel).toEqual({ source: "model", model });
    await h.call("settings.update", { key, value: standard });
    await waitFor(() => expect(chosen()).toBe("Default preset (default)"));
    expect(h.saved()).not.toHaveProperty("mergeQueueModel");
  });

  it("rejects invalid values and unknown keys without changing anything", async () => {
    await using h = await fixture();
    const before = h.saved();
    for (const input of [
      // Not one of the limits offered in Settings, though within the stored range.
      { key: "cakeChat.contextLimitTokens", value: 400_000 },
      { key: "cakeChat.contextLimitTokens", value: "500000" },
      { key: "pi.codemodeInlineBudget", value: -1 },
      { key: "pi.compactionReserveTokens", value: -1 },
      { key: "pi.compactionKeepRecentTokens", value: 1.5 },
      { key: "dictation.cleanupMinimumCharacters", value: -1 },
      { key: "dictation.cleanupMinimumCharacters", value: 1.5 },
      { key: "dictation.cleanupMinimumCharacters", value: "280" },
      { key: "pi.transport", value: "carrier-pigeon" },
      { key: "experimental.dynamicWorkflows", value: true },
      { key: "cakeChat.subagentDefaultModel", value: { source: "telepathy" } },
      { key: "models.defaultPreset", value: "00000000-0000-4000-8000-000000000001" },
      {
        key: "models.temporaryDefaults",
        value: [{ presetId: "00000000-0000-4000-8000-000000000001" }],
      },
      { key: "providers.openai.apiKey", value: "sk-never" },
    ])
      await expect(h.call("settings.update", input)).rejects.toThrow();
    await expect(
      h.call("settings.update", { key: "cakeChat.contextLimitTokens", value: 400_000 }),
    ).rejects.toThrow(/cakeChat\.contextLimitTokens/);
    expect(h.saved()).toBe(before);
    expect(h.reloads).toEqual([]);
  });

  it("never exposes credentials as setting keys or accepts them as values", async () => {
    await using h = await fixture();
    for (const setting of settingsCatalog)
      expect(setting.key).not.toMatch(/api.?key|secret|password|credential|oauth|token(?!s$)/i);
    for (const key of ["providers.anthropic.oauth", "mcp.env"]) {
      await expect(h.call("settings.get", { key })).rejects.toThrow(/Unknown setting/);
      await expect(h.call("settings.update", { key, value: "secret" })).rejects.toThrow();
    }
    expect(h.registry.operationHelp("settings.update")).toContain("cakeChat.contextLimitTokens");
  });

  it("reports a permanent chat's own limit, which its model window lowers", async () => {
    await using h = await fixture();
    const [update] = withChatContextLimit(
      h.registry.definitions().filter((operation) => operation.command === "settings.update"),
      async () => ({
        tokens: 3,
        limit: 200_000,
      }),
    );
    if (!update) throw new Error("Expected settings.update");
    const result = await update.execute(
      { key: "cakeChat.contextLimitTokens", value: 500_000 },
      { signal: new AbortController().signal, toolCallId: "chat", runtime: {} },
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        previous: 300_000,
        value: 500_000,
        effective: {
          configuredLimitTokens: 500_000,
          thisChat: {
            limitTokens: 150_000,
            configuredLimitTokens: 500_000,
            modelLimitTokens: 200_000,
          },
        },
      },
    });
  });
});
