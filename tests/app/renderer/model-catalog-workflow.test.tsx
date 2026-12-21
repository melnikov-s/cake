/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Effect, Queue, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { applicationEventSchema } from "../../../src/contracts/application/cake-rpc-contract";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type {
  ModelOption,
  ModelPreset,
} from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { ChatConfigurationSelector } from "../../../src/renderer/components/chat-configuration-selector";
import { ModelPresetSettings } from "../../../src/renderer/components/model-preset-settings";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { observeApplicationEvents } from "../../../src/renderer/observers/application-events";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { configurationModel, configurationSnapshot } from "./chat-configuration-workflow-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { observerClient, observerRuntime } from "./observers/observer-test-runtime";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

const model = configurationModel({
  authenticated: false,
  authTypes: ["api_key"],
  available: true,
});
const preset: ModelPreset = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Saved choice",
  provider: model.provider,
  modelId: model.id,
  thinkingLevel: "high",
  fastMode: false,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function renderCatalog(
  client: TestClientOverrides,
  runtimeModels?: readonly ModelOption[],
  savedPresets = [preset],
  defaultModelPresetId?: string,
) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: runtimeModels
      ? [sessionSummary({ sessionId: "runtime", projectPath: "/project" })]
      : [],
    client,
  });
  fixture.root.settingsStore.applyApplicationState(0, {
    ...defaultApplicationState(),
    modelPresets: savedPresets,
    defaultModelPresetId,
  });
  const first = fixture.root.sessionRegistry.pendingSessions.prepareStaged("/project", "first");
  const pickers = [first];
  const runtime = runtimeModels
    ? fixture.root.sessionRegistry.load("runtime", "/project")
    : undefined;
  if (runtimeModels)
    applyConversationUpdate(fixture.models.projectConversation("runtime", "/project"), {
      _tag: "Snapshot",
      revision: 1,
      snapshot: configurationSnapshot("runtime", runtimeModels),
    });
  // The real bootstraps load the window catalog, independently of settings hydration.
  await fixture.root.modelCatalogStore.ensureLoaded();
  fixture.root.settingsStore.selectPage("providers");
  const contents = () => (
    <>
      <SettingsPage settings={fixture.root.settingsStore} />
      <section aria-label="Preset editor">
        <ModelPresetSettings settings={fixture.root.settingsStore.modelPresets} />
      </section>
      {pickers.map((session, index) => (
        <section key={session.sessionId} aria-label={`Deferred picker ${index + 1}`}>
          <ChatConfigurationSelector
            configuration={session.conversationSessionStore.configurationStore}
          />
        </section>
      ))}
      {runtime && (
        <section aria-label="Runtime picker">
          <ChatConfigurationSelector
            configuration={runtime.conversationSessionStore.configurationStore}
          />
        </section>
      )}
    </>
  );
  const view = render(contents());
  let disposed = false;
  return {
    root: fixture.root,
    user: userEvent.setup(),
    addPicker() {
      pickers.push(
        fixture.root.sessionRegistry.pendingSessions.prepareStaged("/project", "second"),
      );
      view.rerender(contents());
    },
    [Symbol.dispose]() {
      if (disposed) return;
      disposed = true;
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
const picker = (name: string) =>
  within(screen.getByRole("region", { name })).getByRole("button", { name: "Model configuration" });
const editor = () => within(screen.getByRole("region", { name: "Preset editor" }));
afterEach(cleanup);

describe("Window model catalog workflows", () => {
  it("labels the retired default, permits editing its preset, and offers only live choices", async () => {
    const retired = {
      ...preset,
      id: "00000000-0000-4000-8000-000000000002",
      name: "Old saved choice",
      provider: "antigravity",
      modelId: "gemini",
      thinkingLevel: "off" as const,
    };
    using fixture = await renderCatalog(
      { models: { list: async () => [{ ...model, authenticated: true }] } },
      undefined,
      [retired, preset],
      retired.id,
    );
    const trigger = picker("Deferred picker 1");
    expect(trigger.textContent).toContain("Antigravity (removed)");
    await fixture.user.click(trigger);
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    const choices = within(screen.getByRole("dialog", { name: "Model configuration" }));
    expect(choices.queryByRole("button", { name: /old saved choice/i })).toBeNull();
    expect(screen.getByRole("button", { name: "GPT-5 gpt-5" })).toBeDefined();
    await fixture.user.click(trigger);
    const oldPreset = within(editor().getByText(retired.name).closest("article")!);
    expect(oldPreset.getByText("Antigravity (removed)")).toBeDefined();
    expect(oldPreset.getByRole("button", { name: "Default" })).toHaveProperty("disabled", true);
    await fixture.user.click(oldPreset.getByRole("button", { name: "Edit" }));
    expect(editor().getByRole("button", { name: "Preset model" })).toBeDefined();
  });

  it("provider login/logout/refresh updates the preset editor and existing/new deferred pickers without restart", async () => {
    let authenticated = false;
    let name = model.name;
    const list = vi.fn<Client["models"]["list"]>(async () => [
      {
        ...model,
        name,
        authenticated,
        authSource: authenticated ? "stored" : undefined,
      },
    ]);
    using fixture = await renderCatalog({
      models: {
        list,
        login: async () => {
          authenticated = true;
        },
        logout: async () => {
          authenticated = false;
        },
        refresh: async () => {
          name = "Refreshed GPT";
        },
      },
    });
    expect(editor().getByText("Authentication required")).toBeDefined();
    await fixture.user.click(picker("Deferred picker 1"));
    expect(screen.queryByRole("button", { name: "GPT-5 gpt-5" })).toBeNull();
    await fixture.user.click(picker("Deferred picker 1"));
    await fixture.user.click(editor().getByRole("button", { name: "Edit" }));
    await fixture.user.click(screen.getByRole("button", { name: "Add API key" }));
    await screen.findByText("Connected", { exact: true });
    expect(editor().queryByText("Authentication required")).toBeNull();
    expect(editor().getByRole("textbox", { name: "Name" })).toHaveProperty("value", preset.name);
    fixture.addPicker();

    for (const region of ["Deferred picker 1", "Deferred picker 2"]) {
      await fixture.user.click(picker(region));
      expect(screen.getByRole("button", { name: "GPT-5 gpt-5" })).toBeDefined();
      await fixture.user.click(picker(region));
    }
    await fixture.user.click(screen.getByRole("button", { name: "Refresh models" }));
    await waitFor(() =>
      expect(editor().getByRole("button", { name: "Preset model" }).textContent).toContain(
        "Refreshed GPT",
      ),
    );
    await fixture.user.click(screen.getByRole("button", { name: "Preset model" }));
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    expect(screen.getByRole("button", { name: "Refreshed GPT gpt-5" })).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Preset model" }));
    for (const region of ["Deferred picker 1", "Deferred picker 2"]) {
      await fixture.user.click(picker(region));
      expect(screen.getByRole("button", { name: "Refreshed GPT gpt-5" })).toBeDefined();
      await fixture.user.click(picker(region));
    }
    await fixture.user.click(screen.getByRole("button", { name: "Disconnect" }));
    await screen.findByText("Not connected", { exact: true });
    expect(editor().getByText("Authentication required")).toBeDefined();
    for (const region of ["Deferred picker 1", "Deferred picker 2"]) {
      await fixture.user.click(picker(region));
      expect(screen.queryByRole("button", { name: "Refreshed GPT gpt-5" })).toBeNull();
      await fixture.user.click(picker(region));
    }
    // Initial, login, refresh, opening the Settings picker, logout; never per composer picker.
    expect(list).toHaveBeenCalledTimes(5);
  });

  it("shows a refresh failure without hiding models fetched from successful providers", async () => {
    let models = [{ ...model, authenticated: true }];
    using fixture = await renderCatalog({
      models: {
        list: async () => models,
        refresh: async () => {
          models = [
            ...models,
            { ...model, authenticated: true, name: "New model", id: "new-model" },
          ];
          throw new Error("Another provider could not refresh");
        },
      },
    });
    await fixture.user.click(screen.getByRole("button", { name: "Refresh models" }));
    await within(screen.getByRole("region", { name: "Providers" })).findByText(
      "Could not load models",
    );
    await fixture.user.click(picker("Deferred picker 1"));
    expect(screen.getByRole("button", { name: "New model new-model" })).toBeDefined();
  });

  it.each(["refresh", "list", "failure"] as const)(
    "concurrent refresh cannot publish stale data (%s finishes late)",
    async (phase) => {
      const oldRefresh = deferred<void>();
      const oldList = deferred<readonly ModelOption[]>();
      const signals: AbortSignal[] = [];
      const list = vi
        .fn<Client["models"]["list"]>()
        .mockResolvedValueOnce([model])
        .mockImplementationOnce((options) => {
          signals.push(options!.signal!);
          return phase === "refresh"
            ? Promise.resolve([
                { ...model, name: "Newest", authenticated: true, authSource: "stored" },
              ])
            : oldList.promise;
        })
        .mockResolvedValue([
          { ...model, name: "Newest", authenticated: true, authSource: "stored" },
        ]);
      using fixture = await renderCatalog({
        models: {
          list,
          refresh: (options) => {
            signals.push(options!.signal!);
            return phase === "refresh" ? oldRefresh.promise : Promise.resolve();
          },
          login: async () => undefined,
        },
      });
      await fixture.user.click(screen.getByRole("button", { name: "Refresh models" }));
      if (phase !== "refresh") await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
      await fixture.user.click(screen.getByRole("button", { name: "Add API key" }));
      await screen.findByText("Connected", { exact: true });
      expect(signals[0]!.aborted).toBe(true);
      await act(async () => {
        if (phase === "refresh") oldRefresh.resolve();
        else if (phase === "failure") oldList.reject(new Error("Stale failure"));
        else oldList.resolve([{ ...model, name: "Stale name" }]);
      });
      expect(editor().queryByText("Authentication required")).toBeNull();
      expect(screen.queryByText("Stale failure")).toBeNull();
      await fixture.user.click(picker("Deferred picker 1"));
      expect(screen.getByRole("button", { name: "Newest gpt-5" })).toBeDefined();
      expect(screen.queryByRole("button", { name: "Stale name gpt-5" })).toBeNull();
      expect(list).toHaveBeenCalledTimes(phase === "refresh" ? 2 : 3);
      expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty(
        "disabled",
        false,
      );
    },
  );

  it("catalog replacement removes stale selected-model labels without losing deferred configuration", async () => {
    let models: readonly ModelOption[] = [{ ...model, authenticated: true }];
    using fixture = await renderCatalog({
      models: {
        list: async () => models,
        refresh: async () => {
          models = [];
        },
      },
    });
    await fixture.user.click(picker("Deferred picker 1"));
    await fixture.user.click(screen.getByRole("button", { name: "GPT-5 gpt-5" }));
    await fixture.user.click(screen.getByRole("button", { name: "Apply" }));
    expect(picker("Deferred picker 1").textContent).toContain("GPT-5");
    await fixture.user.click(screen.getByRole("button", { name: "Refresh models" }));
    await waitFor(() => expect(picker("Deferred picker 1").textContent).toContain("gpt-5"));
    expect(picker("Deferred picker 1").textContent).not.toContain("GPT-5");
    expect(editor().getByText("Model unavailable")).toBeDefined();
    await fixture.user.click(picker("Deferred picker 1"));
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    expect(screen.queryByRole("button", { name: "GPT-5 gpt-5" })).toBeNull();
  });

  it("session-specific capability distinctions survive a shared catalog refresh", async () => {
    using fixture = await renderCatalog(
      {
        models: {
          list: async () => [
            {
              ...model,
              authenticated: true,
              availableThinkingLevels: ["off", "max"],
              fastMode: true,
            },
          ],
          refresh: async () => undefined,
        },
      },
      [
        {
          ...model,
          authenticated: true,
          availableThinkingLevels: ["off", "high"],
          fastMode: false,
        },
      ],
    );
    await fixture.user.click(screen.getByRole("button", { name: "Refresh models" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await fixture.user.click(picker("Runtime picker"));
    expect(screen.getByRole("button", { name: "High" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Max" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Fast mode" })).toBeNull();
    await fixture.user.click(picker("Runtime picker"));
    await fixture.user.click(picker("Deferred picker 1"));
    await fixture.user.click(screen.getByRole("button", { name: "GPT-5 gpt-5" }));
    expect(screen.getByRole("button", { name: "Max" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "High" })).toBeNull();
    expect(screen.getByRole("switch", { name: "Fast mode" })).toBeDefined();
  });

  // Resource disposal has no user-facing control; test the real window owner after unmount.
  it.each(["refresh", "list"] as const)(
    "disposal cancels owned loading during %s and rejects late publication",
    async (phase) => {
      const loading = deferred<void>();
      const models = deferred<readonly ModelOption[]>();
      const signals: AbortSignal[] = [];
      const list = vi
        .fn<Client["models"]["list"]>()
        .mockResolvedValueOnce([model])
        .mockImplementation((options) => {
          signals.push(options!.signal!);
          return models.promise;
        });
      using fixture = await renderCatalog({
        models: {
          list,
          refresh: (options) => {
            signals.push(options!.signal!);
            return phase === "refresh" ? loading.promise : Promise.resolve();
          },
        },
        nonChatModels: {
          list: async (options) => {
            signals.push(options!.signal!);
            return [];
          },
        },
      });
      await fixture.user.click(screen.getByRole("button", { name: "Refresh models" }));
      if (phase === "list") await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
      const catalog = fixture.root.modelCatalogStore;
      fixture[Symbol.dispose]();
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      await act(async () => {
        loading.resolve();
        models.resolve([{ ...model, name: "Late result" }]);
      });
      expect(catalog.models[0]?.name).toBe(model.name);
      expect(list).toHaveBeenCalledTimes(phase === "refresh" ? 1 : 2);
    },
  );
});

const available: ModelOption = { ...model, authenticated: true };
const newlyReleased: ModelOption = { ...available, id: "gpt-6", name: "GPT-6" };

/** One window on Settings → Models, receiving the backend's application events. */
async function openModelSettings(client: TestClientOverrides) {
  const fixture = createRendererStoreFixture({ client });
  fixture.root.settingsStore.applyApplicationState(0, {
    ...defaultApplicationState(),
    modelPresets: [{ ...preset, modelId: newlyReleased.id }],
    utilityModel: { provider: model.provider, modelId: newlyReleased.id, thinkingLevel: "off" },
  });
  await fixture.root.modelCatalogStore.ensureLoaded();
  const events = Effect.runSync(Queue.unbounded<typeof applicationEventSchema.Type>());
  const runtime = observerRuntime(
    observerClient({ events: { application: () => Stream.fromQueue(events) } }),
  );
  const cancel = observeApplicationEvents(runtime, fixture.root);
  const view = render(<SettingsPage settings={fixture.root.settingsStore} />);
  return {
    root: fixture.root,
    user: userEvent.setup(),
    async catalogChanged() {
      await act(async () => {
        Queue.offerUnsafe(events, { type: "models-catalog-changed" });
        await Effect.runPromise(Queue.take(runtime.consumed));
      });
    },
    async [Symbol.asyncDispose]() {
      view.unmount();
      cancel();
      await runtime.dispose();
      fixture[Symbol.dispose]();
    },
  };
}
const presetPicker = () => screen.getByRole("button", { name: "Preset model" });
const utilityPicker = () => screen.getByRole("button", { name: "Utility model" });
const refreshButton = () => screen.getByRole("button", { name: /^Refresh/ });

describe("Settings → Models follows the backend's catalog", () => {
  it("shows a newly released model in the preset and utility pickers, even while one is open", async () => {
    let models = [available];
    await using settings = await openModelSettings({ models: { list: async () => models } });
    expect(screen.getByText("Model unavailable")).toBeDefined();
    await settings.user.click(screen.getByRole("button", { name: "Edit" }));
    await settings.user.click(utilityPicker());
    await settings.user.click(screen.getByRole("button", { name: "Change model" }));
    expect(screen.queryByRole("button", { name: "GPT-6 gpt-6" })).toBeNull();

    models = [available, newlyReleased];
    await settings.catalogChanged();
    expect(await screen.findByRole("button", { name: "GPT-6 gpt-6" })).toBeDefined();
    expect(utilityPicker().textContent).toContain("GPT-6");
    expect(presetPicker().textContent).toContain("GPT-6");
    expect(screen.queryByText("Model unavailable")).toBeNull();
    expect(refreshButton()).toHaveProperty("disabled", false);
  });

  it("re-reads the catalog when a picker opens, in case no change was announced", async () => {
    let models = [available];
    await using settings = await openModelSettings({ models: { list: async () => models } });
    models = [available, newlyReleased];
    await settings.user.click(utilityPicker());
    await waitFor(() => expect(utilityPicker().textContent).toContain("GPT-6"));
  });

  it("refreshes from Settings → Models and shows a failure there beside the models that did load", async () => {
    let models = [available];
    const refreshing = deferred<void>();
    await using settings = await openModelSettings({
      models: { list: async () => models, refresh: () => refreshing.promise },
    });
    await settings.user.click(refreshButton());
    expect(refreshButton().textContent).toBe("Refreshing…");
    expect(refreshButton()).toHaveProperty("disabled", true);

    // The backend announces the change to every window just before it answers this one.
    models = [available, newlyReleased];
    await settings.catalogChanged();
    await act(async () => refreshing.reject(new Error("Another provider could not refresh")));
    expect(await screen.findByText("Could not load models")).toBeDefined();
    expect(utilityPicker().textContent).toContain("GPT-6");
    expect(refreshButton().textContent).toBe("Refresh models");
  });

  it("repeats a read that a change overtook instead of keeping its older answer", async () => {
    const older = deferred<readonly ModelOption[]>();
    const list = vi
      .fn<Client["models"]["list"]>()
      .mockResolvedValueOnce([available])
      .mockReturnValueOnce(older.promise)
      .mockResolvedValue([available, newlyReleased]);
    await using settings = await openModelSettings({
      models: { list, refresh: () => new Promise(() => {}) },
    });
    await settings.user.click(refreshButton());
    // Another operation supersedes the refresh and reads before the canceled refresh settles.
    await act(async () => void settings.root.modelCatalogStore.reload());
    expect(list).toHaveBeenCalledTimes(2);
    await settings.catalogChanged();
    await settings.catalogChanged();
    await act(async () => older.resolve([available]));
    await waitFor(() => expect(utilityPicker().textContent).toContain("GPT-6"));
    expect(list).toHaveBeenCalledTimes(3);
    expect(refreshButton()).toHaveProperty("disabled", false);
  });

  it.each(["never answers", "fails"])(
    "shows chat models when the image and classifier list %s",
    async (problem) => {
      let models = [available];
      let nonChat = async (): Promise<never[]> => [];
      await using settings = await openModelSettings({
        models: { list: async () => models },
        nonChatModels: { list: () => nonChat() },
      });
      models = [available, newlyReleased];
      nonChat =
        problem === "fails"
          ? () => Promise.reject(new Error("No image models"))
          : () => new Promise(() => {});
      await settings.catalogChanged();
      await waitFor(() => expect(utilityPicker().textContent).toContain("GPT-6"));
    },
  );

  it("updates an open permanent chat picker's catalog", async () => {
    let models = [available];
    await using settings = await openModelSettings({
      models: { list: async () => models, coordinatorList: async () => models },
    });
    const { coordinator } = settings.root.modelCatalogStore;
    await act(() => coordinator.ensureLoaded());
    models = [available, newlyReleased];
    await settings.catalogChanged();
    await waitFor(() => expect(coordinator.models.map(({ id }) => id)).toContain("gpt-6"));
  });
});
