/** @vitest-environment jsdom */
import { StoreProvider } from "r-state-tree/react";
import {
  act,
  cleanup,
  fireEvent,
  queries,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { IntegrationPluginInfo } from "../../../src/contracts/integrations/plugins";
import type { ModelReferenceSelection } from "../../../src/contracts/model-presets/cake-model-selection";
import {
  modelReferenceLabel,
  serializeModelReference,
  splitModelReferences,
} from "../../../src/contracts/model-presets/model-reference";
import { Chat } from "../../../src/renderer/components/chat";
import { MessageReferenceText } from "../../../src/renderer/components/message-reference-text";
import type { ComposerInputElement } from "../../../src/renderer/lib/composer-input-element";
import {
  configurationModel,
  configurationSnapshot,
  renderChatConfiguration,
} from "./chat-configuration-workflow-fixture";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

const pi = { id: "pi", name: "Pi", builtin: true };
const harbor: IntegrationPluginInfo = {
  id: "harbor.fleet",
  name: "Harbor",
  icon: "waves",
  builtin: false,
};
const local = configurationModel();
const region = {
  id: "region",
  label: "Region",
  type: "select" as const,
  choices: ["north", "south"],
};
const phrase = {
  id: "gatewayPhrase",
  label: "Gateway phrase",
  type: "string" as const,
  secret: true,
};
const effort = { id: "effort", label: "Effort", type: "select" as const, choices: ["low", "high"] };
const owned = {
  integration: harbor.id,
  providerName: "Harbor",
  reasoning: false,
  availableThinkingLevels: ["off" as const],
};
// The same provider and model ID as the Pi model: only the integration tells them apart.
const swift = configurationModel({ ...owned, name: "Harbor Swift", options: [region, phrase] });
const deep = configurationModel({
  ...owned,
  id: "deep",
  name: "Harbor Deep",
  options: [region, phrase, effort],
});
const info = {
  integration: harbor.id,
  name: harbor.name,
  providers: [],
  options: [region, phrase],
  defaults: { provider: swift.provider, modelId: swift.id },
};
const preset = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Fleet review",
  integration: harbor.id,
  options: { effort: "high", gatewayPhrase: "do-not-share" },
  provider: deep.provider,
  modelId: deep.id,
  thinkingLevel: "off" as const,
  fastMode: false,
};
const chosen: ModelReferenceSelection = {
  integration: harbor.id,
  options: { region: "south", effort: "high" },
  provider: deep.provider,
  modelId: deep.id,
  thinkingLevel: "off",
  fastMode: false,
  integrationName: harbor.name,
};
const catalog = (overrides: TestClientOverrides = {}): TestClientOverrides => ({
  electron: { showComposerContextMenu: async () => "insert-model" },
  integrationPlugins: { list: async () => [pi, harbor] },
  nonChatModels: { list: async () => [] },
  models: {
    list: async (options) => {
      options?.onIntegrations?.([info]);
      return [local, swift, deep];
    },
  },
  ...overrides,
});
const input = () => screen.getByRole<ComposerInputElement>("combobox", { name: /^Message/ });
type Picker = ReturnType<typeof within<typeof queries>>;
/** The picker focuses its search field in the frame after a view opens, sooner than anyone could
 * press something else. */
const focusSettled = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
async function openPicker() {
  fireEvent.contextMenu(input(), { clientX: 10, clientY: 20 });
  const picker = within(await screen.findByRole("dialog", { name: "Model reference" }));
  await focusSettled();
  return picker;
}
const iconsIn = (element: Element) =>
  [...element.querySelectorAll('[data-slot="integration-icon"]')].map((icon) =>
    icon.getAttribute("data-icon"),
  );
const integrationSelector = (picker: Picker) =>
  picker.getByRole("combobox", { name: "Integration" });
async function showIntegration(
  user: ReturnType<typeof userEvent.setup>,
  picker: Picker,
  name: string,
) {
  await user.click(integrationSelector(picker));
  await user.click(picker.getByRole("option", { name }));
}
const search = (picker: Picker) => picker.getByLabelText("Search presets and models");
const referencesIn = (text: string) =>
  splitModelReferences(text).flatMap((part) => (part.model ? [part.model] : []));
afterEach(cleanup);

describe("references to integration models", () => {
  it("offers integrations beside Pi, finds them by either name, and inserts exactly what was chosen", async () => {
    using fixture = renderChatConfiguration({
      models: [local],
      presets: [preset],
      client: catalog(),
    });
    const picker = await openPicker();
    const section = within(await picker.findByRole("region", { name: "Harbor" }));
    expect(within(picker.getByRole("region", { name: "OpenAI" })).getByText("GPT-5")).toBeTruthy();
    expect(section.getByRole("button", { name: "Default model Harbor Swift" })).toBeTruthy();
    expect(picker.getByRole("button", { name: /Fleet review/ })).toBeTruthy();

    // Its icon marks the section and each preset or match of its own. Pi stays unmarked.
    const row = (name: RegExp) => picker.getByRole("button", { name });
    expect(iconsIn(picker.getByRole("region", { name: "Harbor" }))).toEqual(["waves"]);
    expect(iconsIn(row(/Fleet review/))).toEqual(["waves"]);
    expect(iconsIn(picker.getByRole("region", { name: "OpenAI" }))).toEqual([]);

    // Like the chat's own picker, it can show one integration at a time.
    const sections = () =>
      picker.getAllByRole("region").map((region) => region.getAttribute("aria-label"));
    await showIntegration(fixture.user, picker, "Harbor");
    expect(sections()).toEqual(["Model presets", "Harbor"]);
    await showIntegration(fixture.user, picker, "Pi");
    expect(sections()).toEqual(["OpenAI"]);
    await showIntegration(fixture.user, picker, "All");
    expect(sections()).toEqual(["Model presets", "OpenAI", "Harbor"]);

    // The integration's name finds all of it; a model's name finds that model.
    await fixture.user.type(search(picker), "harbor");
    const names = () =>
      within(picker.getByRole("region", { name: "Models" }))
        .getAllByRole("button")
        .map((row) => row.textContent);
    expect(names().toSorted()).toEqual([
      "Default modelHarbor: Harbor Swift",
      "Harbor DeepHarbor: openai/deep",
      "Harbor SwiftHarbor: openai/gpt-5",
    ]);
    expect(picker.getByRole("button", { name: /Fleet review/ })).toBeTruthy();
    await fixture.user.clear(search(picker));
    await fixture.user.type(search(picker), "deep");
    expect(names()).toEqual(["Harbor DeepHarbor: openai/deep"]);
    expect(iconsIn(row(/Harbor Deep/))).toEqual(["waves"]);
    await fixture.user.click(row(/Harbor Deep/));

    // The option holding a credential is not offered: this text goes to a model.
    expect(picker.queryByLabelText("Gateway phrase")).toBeNull();
    expect(picker.getAllByLabelText("Effort")).toHaveLength(1);
    await fixture.user.selectOptions(picker.getByLabelText("Region"), "south");
    await fixture.user.selectOptions(picker.getByLabelText("Effort"), "high");
    await fixture.user.click(picker.getByRole("button", { name: "Apply" }));
    expect(referencesIn(fixture.chatStore.draft)).toEqual([chosen]);
    const chip = screen.getByRole("button", {
      name: "Edit model reference: Harbor · deep · high",
    });
    expect(chip.dataset.tooltip).toBe(
      "Integration: Harbor\nModel: openai/deep\nregion: south\neffort: high",
    );

    // Editing changes only what the user touches.
    await fixture.user.click(chip);
    const edit = within(await screen.findByRole("dialog", { name: "Model reference" }));
    expect(edit.getByText("openai/deep").parentElement!.textContent).toBe("Harbor: openai/deep");
    expect(integrationSelector(edit).textContent).toBe("Harbor");
    await fixture.user.selectOptions(edit.getByLabelText("Effort"), "low");
    await fixture.user.click(edit.getByRole("button", { name: "Apply" }));
    expect(referencesIn(fixture.chatStore.draft)).toEqual([
      { ...chosen, options: { region: "south", effort: "low" } },
    ]);
  });

  it("marks integrations with the user's icon, their own or a plug, and follows a change", async () => {
    const image = { mimeType: "image/png", data: "aWNvbg==" } as const;
    let plugins: IntegrationPluginInfo[] = [
      pi,
      harbor,
      { id: "dock", name: "Dock", builtin: false, icon: image, iconChosen: true },
      { id: "pier", name: "Pier", builtin: false },
    ];
    using fixture = renderChatConfiguration({
      models: [local],
      client: catalog({ integrationPlugins: { list: async () => plugins } }),
    });
    const picker = await openPicker();
    await picker.findByRole("region", { name: "Pier" });
    const selector = integrationSelector(picker);
    expect([selector.textContent, iconsIn(selector)]).toEqual(["All", []]);
    await fixture.user.click(selector);
    const marks = () =>
      picker.getAllByRole("option").map((option) => [option.textContent, ...iconsIn(option)]);
    expect(marks()).toEqual([
      ["All"],
      ["Pi"],
      ["Harbor", "waves"],
      ["Dock", "image"],
      ["Pier", "fallback"],
    ]);
    const heading = (name: string) => iconsIn(picker.getByRole("region", { name }));
    expect(["Harbor", "Dock", "Pier"].flatMap(heading)).toEqual(["waves", "image", "fallback"]);
    expect(
      picker.getByRole("region", { name: "Dock" }).querySelector("img")?.getAttribute("src"),
    ).toBe("data:image/png;base64,aWNvbg==");

    // A new choice in Settings shows at once, also in an open list.
    plugins = plugins.map((entry) =>
      entry.id === "pier" ? { ...entry, icon: "leaf", iconChosen: true } : entry,
    );
    await act(() => fixture.chatStore.configuration!.catalog.integrations.load());
    expect(marks().at(-1)).toEqual(["Pier", "leaf"]);
    expect(heading("Pier")).toEqual(["leaf"]);
    await fixture.user.click(picker.getByRole("option", { name: "Pier" }));
    expect([selector.textContent, iconsIn(selector)]).toEqual(["Pier", ["leaf"]]);
  });

  it("works from the keyboard like a select, and Escape closes only its list", async () => {
    using fixture = renderChatConfiguration({ models: [local], client: catalog() });
    const picker = await openPicker();
    await picker.findByRole("region", { name: "Harbor" });
    const selector = integrationSelector(picker);
    act(() => selector.focus());
    const active = () =>
      document.getElementById(selector.getAttribute("aria-activedescendant") ?? "")?.textContent;
    await fixture.user.keyboard("{ArrowDown}");
    expect([selector.getAttribute("aria-expanded"), active()]).toEqual(["true", "All"]);
    await fixture.user.keyboard("{End}");
    expect(active()).toBe("Harbor");
    await fixture.user.keyboard("{ArrowDown}{ArrowUp}");
    expect(active()).toBe("Pi");
    await fixture.user.keyboard("{Escape}");
    expect(picker.queryByRole("listbox")).toBeNull();
    expect(selector.textContent).toBe("All");
    await fixture.user.keyboard(" {End}{Enter}");
    expect(selector.textContent).toBe("Harbor");
    expect(document.activeElement).toBe(selector);
    expect(picker.queryByRole("region", { name: "OpenAI" })).toBeNull();
    // Leaving it closes the list without choosing.
    await fixture.user.keyboard("{Enter}{Home}{Tab}");
    expect(picker.queryByRole("listbox")).toBeNull();
    expect(selector.textContent).toBe("Harbor");
    await fixture.user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Model reference" })).toBeNull();
  });

  it("keeps a Pi model, an integration's model with the same ID, and its default apart", async () => {
    using fixture = renderChatConfiguration({ models: [local], client: catalog() });
    const { integrationName, ...unnamed } = chosen;
    const pick = async (section: string, name: RegExp) => {
      const picker = await openPicker();
      const region = within(await picker.findByRole("region", { name: section }));
      await fixture.user.click(region.getByRole("button", { name }));
      await fixture.user.click(picker.getByRole("button", { name: "Apply" }));
      const [reference] = referencesIn(fixture.chatStore.draft);
      act(() => fixture.chatStore.setDraft(""));
      return reference;
    };
    const plain = {
      provider: local.provider,
      modelId: local.id,
      thinkingLevel: "off",
      fastMode: false,
    };
    const named = { integration: unnamed.integration, integrationName };
    expect(await pick("OpenAI", /GPT-5/)).toEqual(plain);
    expect(await pick("Harbor", /Harbor Swift openai/)).toEqual({ ...plain, ...named });
    const unspecified = await pick("Harbor", /Default model/);
    expect(unspecified).toEqual({ ...plain, ...named, provider: "", modelId: "" });
    expect(modelReferenceLabel(unspecified!)).toBe("Harbor · Default model");
  });

  it("names a preset's credential without its value, and keeps that through an edit", async () => {
    using fixture = renderChatConfiguration({
      models: [local],
      presets: [preset],
      client: catalog(),
    });
    const picker = await openPicker();
    await fixture.user.click(await picker.findByRole("button", { name: /Fleet review/ }));
    const expected = {
      ...chosen,
      options: { effort: "high" },
      preset: { id: preset.id },
      presetName: preset.name,
      withheldOptions: ["gatewayPhrase"],
    };
    expect(referencesIn(fixture.chatStore.draft)).toEqual([expected]);
    expect(fixture.chatStore.draft).not.toContain("do-not-share");
    const chip = screen.getByRole("button", { name: /Harbor · deep · high/ });
    expect(chip.dataset.tooltip).toContain("Preset: Fleet review");
    await fixture.user.click(chip);
    const edit = within(await screen.findByRole("dialog", { name: "Model reference" }));
    await fixture.user.selectOptions(edit.getByLabelText("Region"), "north");
    await fixture.user.click(edit.getByRole("button", { name: "Apply" }));
    expect(referencesIn(fixture.chatStore.draft)).toEqual([
      { ...expected, options: { effort: "high", region: "north" } },
    ]);
  });

  it("survives copying, a draft reload and sending without a change", async () => {
    const text = `Use ${serializeModelReference(chosen)} for this.`;
    const original = renderChatConfiguration({ models: [local], client: catalog() });
    act(() => original.chatStore.setDraft(text));
    const setData = vi.fn();
    act(() => input().focus());
    input().setSelectionRange(0, text.length);
    fireEvent.copy(input(), { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith("text/plain", text);
    const saved = original.snapshot();
    original[Symbol.dispose]();

    const prompt = vi.fn(async () => TurnId.make("00000000-0000-4000-8000-000000000002"));
    using restored = renderChatConfiguration({
      snapshot: saved,
      models: [local],
      client: catalog({ sessionChats: { prompt } }),
    });
    expect(screen.getByRole("button", { name: /Harbor · deep · high/ })).toBeTruthy();
    await restored.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ text }), expect.anything());
    using sent = unmountOnDispose(render(<MessageReferenceText text={text} />));
    expect(sent.container.textContent).toBe("Use Harbor · deep · high for this.");
  });

  it("copies a sent reference as itself, also when the selection cuts into its chip", async () => {
    const token = serializeModelReference(chosen);
    using fixture = renderChatConfiguration({ models: [local], client: catalog() });
    fixture.publish({
      ...configurationSnapshot("first", [local]),
      parts: [
        {
          id: "sent",
          kind: "text",
          role: "user",
          text: `Use ${token} for this.`,
          status: "complete",
        },
      ],
    });
    const chip = await screen.findByText("Harbor · deep · high");
    const content = chip.closest('[data-slot="message-content"]')!;
    const copy = () => {
      const setData = vi.fn();
      fireEvent.copy(content, { clipboardData: { setData } });
      return setData.mock.calls;
    };
    const selection = window.getSelection()!;
    selection.selectAllChildren(content);
    expect(copy()).toEqual([["text/plain", `Use ${token} for this.`]]);
    selection.setBaseAndExtent(chip.nextSibling!, 4, chip.firstChild!, 3);
    expect(copy()).toEqual([["text/plain", `${token} for`]]);
    // The page looks the same afterwards, and other text is left to the browser.
    expect([chip.textContent, selection.focusNode, selection.focusOffset]).toEqual([
      "Harbor · deep · high",
      chip.firstChild,
      3,
    ]);
    selection.setBaseAndExtent(chip.nextSibling!, 0, chip.nextSibling!, 4);
    expect(copy()).toEqual([]);
  });

  it("offers only what can run, and says why the rest cannot", async () => {
    let plugins: IntegrationPluginInfo[] = [pi, { ...harbor, builtin: true, enabled: false }];
    let rows = [local, swift, deep];
    let problem: string | undefined;
    using fixture = renderChatConfiguration({
      models: [local],
      presets: [preset],
      client: catalog({
        integrationPlugins: { list: async () => plugins },
        models: {
          list: async (options) => {
            options?.onIntegrations?.([
              problem
                ? { integration: harbor.id, name: harbor.name, providers: [], error: problem }
                : info,
            ]);
            return rows;
          },
        },
      }),
    });
    const { catalog: directory } = fixture.chatStore.configuration!;
    const reload = () =>
      act(async () => {
        await directory.integrations.load();
        await directory.reload();
      });
    act(() => fixture.chatStore.setDraft(serializeModelReference(chosen)));
    const reopen = async () => {
      await fixture.user.keyboard("{Escape}");
      await fixture.user.click(screen.getByRole("button", { name: /Edit model reference/ }));
      return within(await screen.findByRole("dialog", { name: "Model reference" }));
    };

    // Turned off: not on offer, and the reference in the draft says so.
    let picker = await reopen();
    expect((await picker.findByRole("alert")).textContent).toBe(
      "Harbor is turned off. Turn it on in Settings → Integrations.",
    );
    await fixture.user.click(picker.getByRole("button", { name: /Change model/ }));
    await focusSettled();
    expect(picker.queryByRole("region", { name: "Harbor" })).toBeNull();
    expect(picker.queryByRole("button", { name: /Fleet review/ })).toBeNull();
    // Another integration takes the user's own choice.
    expect(picker.queryByRole("button", { name: /GPT-5/ })).toBeNull();
    expect(integrationSelector(picker).textContent).toBe("Harbor (unavailable)");
    expect(iconsIn(integrationSelector(picker))).toEqual(["waves"]);
    await showIntegration(fixture.user, picker, "All");
    expect(picker.getByRole("button", { name: /GPT-5/ })).toBeTruthy();

    // On, but the model was withdrawn. The Pi model with the same provider is no substitute.
    plugins = [pi, harbor];
    rows = [local, swift];
    await reload();
    picker = await reopen();
    expect((await picker.findByRole("alert")).textContent).toBe(
      "Harbor does not offer openai/deep.",
    );

    // On, but it cannot list its models.
    problem = `${harbor.id}: Sign in to Harbor first.`;
    rows = [local];
    await reload();
    picker = await reopen();
    await fixture.user.click(picker.getByRole("button", { name: /Change model/ }));
    await focusSettled();
    const section = within(picker.getByRole("region", { name: "Harbor" }));
    expect(section.getByText("Sign in to Harbor first.")).toBeTruthy();
    expect(section.queryByRole("button")).toBeNull();
    await fixture.user.type(search(picker), "harbor");
    expect(picker.getByText("Sign in to Harbor first.")).toBeTruthy();
  });

  it.each([CAKE_CHAT_SESSION_ID, `project-chat:${"a".repeat(64)}`])(
    "lets permanent chat %s name an integration in a message without changing its own model",
    async (sessionId) => {
      const user = userEvent.setup();
      let finish = () => {};
      const held = new Promise<void>((resolve) => (finish = resolve));
      using fixture = createRendererStoreFixture({
        projects: [projectRecord({ path: "/project" })],
        client: {
          ...catalog({
            models: {
              coordinatorList: async () => [local],
              list: async (options) => {
                await held;
                options?.onIntegrations?.([info]);
                return [local, swift, deep];
              },
            },
          }),
        },
      });
      const { root } = fixture;
      root.settingsStore.applyApplicationState(1, {
        ...defaultApplicationState(),
        modelPresets: [preset],
      });
      const chats = root.cakeChatCollectionStore;
      await chats.initialize();
      chats.pendingSessions.create(sessionId);
      const { chatStore } = chats.registry.load(sessionId).conversationSessionStore;
      using _view = unmountOnDispose(
        render(
          <StoreProvider store={root}>
            <Chat store={chatStore} composerFocusEnabled={false} />
          </StoreProvider>,
        ),
      );
      const picker = await openPicker();
      // Pi's models do not wait for the integrations.
      expect(await picker.findByRole("button", { name: /GPT-5/ })).toBeTruthy();
      expect(picker.getByText("Loading integrations…")).toBeTruthy();
      await act(async () => finish());
      expect(picker.queryByText("Loading integrations…")).toBeNull();
      await user.click(picker.getByRole("button", { name: /Harbor Deep/ }));
      await user.selectOptions(picker.getByLabelText("Region"), "south");
      await user.selectOptions(picker.getByLabelText("Effort"), "high");
      await user.click(picker.getByRole("button", { name: "Apply" }));
      expect(referencesIn(chatStore.draft)).toEqual([chosen]);
      expect(chatStore.configuration?.integration).toBe("pi");
      expect(chatStore.configuration?.presets).toEqual([]);
    },
  );

  it("names Pi and other integrations correctly from a session that runs on an integration", async () => {
    using fixture = renderChatConfiguration({
      models: [],
      presets: [preset],
      client: catalog(),
    });
    fixture.publish({
      ...configurationSnapshot("first", []),
      integration: harbor.id,
      integrationCapabilities: { configure: true },
      model: { provider: swift.provider, id: swift.id, name: swift.name },
    });
    const picker = await openPicker();
    const section = within(await picker.findByRole("region", { name: "Harbor" }));
    await fixture.user.click(section.getByRole("button", { name: /Harbor Swift openai/ }));
    await fixture.user.click(picker.getByRole("button", { name: "Apply" }));
    const again = await openPicker();
    await fixture.user.click(
      within(again.getByRole("region", { name: "OpenAI" })).getByText("GPT-5"),
    );
    await fixture.user.click(again.getByRole("button", { name: "Apply" }));
    expect(
      referencesIn(fixture.chatStore.draft)
        .map((reference) => reference.integration)
        .toSorted(),
    ).toEqual([harbor.id, undefined]);
  });
});
