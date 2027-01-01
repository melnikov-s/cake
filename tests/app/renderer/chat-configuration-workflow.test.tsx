/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TurnId,
  type ConversationSnapshot,
} from "../../../src/contracts/conversations/conversation-data";
import type {
  ModelOption,
  ModelPreset,
} from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import {
  applyConversationLifecycle,
  applyConversationUpdate,
} from "../../../src/renderer/reducers/ConversationReducer";
import {
  configurationModel,
  configurationSnapshot,
  effortLevels,
  renderChatConfiguration,
} from "./chat-configuration-workflow-fixture";

const gpt = configurationModel();
const opus = configurationModel({
  provider: "anthropic",
  providerName: "Anthropic",
  id: "claude-opus",
  name: "Claude Opus",
  availableThinkingLevels: ["low", "high", "xhigh", "max"],
  fastMode: true,
});
const locked = configurationModel({
  provider: "anthropic",
  providerName: "Anthropic",
  id: "locked",
  name: "Disconnected model",
  availableThinkingLevels: ["off"],
  authenticated: false,
});
const preset: ModelPreset = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Deep review",
  provider: opus.provider,
  modelId: opus.id,
  thinkingLevel: "max",
  fastMode: true,
};
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
const picker = () => screen.getByRole("button", { name: "Model configuration" });
async function submit(user: ReturnType<typeof renderChatConfiguration>["user"], text: string) {
  await user.type(screen.getByRole("combobox", { name: "Message" }), text);
  await user.click(screen.getByRole("button", { name: "Send" }));
}

afterEach(cleanup);

describe("Chat configuration workflow", () => {
  it("selects distinct same-model preset prompts and clears identity on a raw model selection", async () => {
    const concise = { ...preset, name: "Concise", promptFile: "/cake/prompts/concise.md" };
    const detailed = {
      ...concise,
      id: "00000000-0000-4000-8000-000000000002",
      name: "Detailed",
      promptFile: "/cake/prompts/detailed.md",
    };
    const catalog = [opus];
    const applyConfiguration = vi.fn<Client["sessionChats"]["applyConfiguration"]>(
      async ({ configuration }) => {
        fixture.publish({
          ...configurationSnapshot("first", catalog),
          thinkingLevel: configuration.thinkingLevel,
          fastMode: configuration.fastMode,
          preset: configuration.preset,
        });
      },
    );
    using fixture = renderChatConfiguration({
      models: catalog,
      presets: [concise, detailed],
      client: { sessionChats: { applyConfiguration } },
    });
    for (const selected of [concise, detailed]) {
      await fixture.user.click(picker());
      await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
      await fixture.user.click(
        screen.getByRole("button", { name: `${selected.name} Max, Fast, anthropic/claude-opus` }),
      );
      await waitFor(() => expect(picker().textContent).toContain(selected.name));
      expect(applyConfiguration).toHaveBeenLastCalledWith(
        {
          sessionId: "first",
          configuration: expect.objectContaining({
            preset: { id: selected.id, promptFile: selected.promptFile },
          }),
        },
        expect.anything(),
      );
    }
    await fixture.user.click(picker());
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    await fixture.user.click(screen.getByRole("button", { name: "Claude Opus claude-opus" }));
    await fixture.user.selectOptions(screen.getByLabelText("Effort"), "high");
    await fixture.user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(applyConfiguration).toHaveBeenCalledTimes(3));
    expect(applyConfiguration.mock.calls.at(-1)?.[0].configuration.preset).toBeUndefined();
    expect(picker().textContent).toContain("Claude Opus");
  });
  // In-process tests prove rendered availability and payloads, not native popover/focus behavior.
  it("offers authenticated models with per-conversation capabilities and follows authoritative replacements", async () => {
    const list = vi.fn<Client["models"]["list"]>(async () => []);
    const limitedOpus = {
      ...opus,
      availableThinkingLevels: ["low", "high"] as const,
      fastMode: false,
    };
    using fixture = renderChatConfiguration({
      client: { models: { list } },
      models: [gpt, opus, locked],
      secondaryModels: [limitedOpus],
    });
    const first = within(screen.getByRole("region", { name: "First conversation" }));
    const second = within(screen.getByRole("region", { name: "Second conversation" }));
    const firstPicker = first.getByRole("button", { name: "Model configuration" });
    const secondPicker = second.getByRole("button", { name: "Model configuration" });
    expect(firstPicker.textContent).toContain("GPT-5");
    expect(secondPicker.textContent).toContain("Claude Opus");
    expect(secondPicker.textContent).toContain("High");
    expect(list).not.toHaveBeenCalled();

    await fixture.user.click(firstPicker);
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    expect(screen.getByRole("button", { name: "GPT-5 gpt-5" })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Disconnected model/ })).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Claude Opus claude-opus" }));
    expect(effortLevels()).toContain("Max");
    expect(screen.getByRole("switch", { name: "Fast mode" })).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));

    await fixture.user.click(secondPicker);
    expect(effortLevels()).toEqual(["Low", "High"]);
    expect(screen.queryByRole("switch", { name: "Fast mode" })).toBeNull();
    await fixture.user.click(secondPicker);

    await fixture.user.click(firstPicker);
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    fixture.publish(
      configurationSnapshot("first", [
        { ...gpt, name: "Refreshed current model" },
        limitedOpus,
        { ...locked, name: "Newly connected model", authenticated: true },
      ]),
    );
    expect(firstPicker.textContent).toContain("Refreshed current model");
    expect(screen.getByRole("button", { name: "Newly connected model locked" })).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Claude Opus claude-opus" }));
    expect(effortLevels()).toEqual(["Low", "High"]);
    expect(screen.queryByRole("switch", { name: "Fast mode" })).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
    await fixture.user.click(firstPicker);
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    fixture.publish(
      configurationSnapshot("first", [
        gpt,
        { ...limitedOpus, authenticated: false },
        { ...locked, name: "Newly connected model", authenticated: true },
      ]),
    );
    expect(screen.queryByRole("button", { name: "Claude Opus claude-opus" })).toBeNull();
    expect(screen.getByRole("button", { name: "Newly connected model locked" })).toBeDefined();
    expect(list).not.toHaveBeenCalled();
  });

  it("applies reasoning, model capabilities and named presets to the active runtime", async () => {
    const catalog = [gpt, opus, locked];
    let snapshot: ConversationSnapshot = {
      ...configurationSnapshot("first", catalog),
      thinkingLevel: "medium",
    };
    const list = vi.fn<Client["models"]["list"]>(async () => catalog);
    const setThinkingLevel = vi.fn<Client["sessionChats"]["setThinkingLevel"]>(
      async ({ level }) => {
        snapshot = { ...snapshot, thinkingLevel: level };
        fixture.publish(snapshot);
      },
    );
    const applyConfiguration = vi.fn<Client["sessionChats"]["applyConfiguration"]>(
      async ({ configuration }) => {
        const model = catalog.find(
          (candidate) =>
            candidate.provider === configuration.provider && candidate.id === configuration.modelId,
        );
        if (!model) throw new Error("Requested a model outside the fake runtime catalog");
        snapshot = {
          ...configurationSnapshot("first", [
            model,
            ...catalog.filter((candidate) => candidate !== model),
          ]),
          thinkingLevel: configuration.thinkingLevel,
          fastMode: configuration.fastMode,
          preset: configuration.preset,
        };
        fixture.publish(snapshot);
      },
    );
    using fixture = renderChatConfiguration({
      models: catalog,
      presets: [preset],
      client: { models: { list }, sessionChats: { setThinkingLevel, applyConfiguration } },
    });
    fixture.publish(snapshot);
    expect(picker().textContent).toContain("Medium");

    await fixture.user.click(picker());
    await fixture.user.selectOptions(screen.getByLabelText("Effort"), "high");
    await fixture.user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(setThinkingLevel).toHaveBeenCalledOnce());
    expect(setThinkingLevel).toHaveBeenCalledWith(
      { sessionId: "first", level: "high" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(picker().textContent).toContain("High");
    expect(screen.queryByRole("dialog")).toBeNull();

    await fixture.user.click(picker());
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    await fixture.user.click(screen.getByRole("button", { name: "Claude Opus claude-opus" }));
    expect(effortLevels()).not.toContain("Medium");
    await fixture.user.selectOptions(screen.getByLabelText("Effort"), "Xhigh");
    await fixture.user.click(screen.getByRole("switch", { name: "Fast mode" }));
    expect(applyConfiguration).not.toHaveBeenCalled();
    expect(picker().textContent).toContain("GPT-5");
    await fixture.user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(applyConfiguration).toHaveBeenCalledOnce());
    expect(applyConfiguration).toHaveBeenCalledWith(
      {
        sessionId: "first",
        configuration: {
          provider: "anthropic",
          modelId: "claude-opus",
          thinkingLevel: "xhigh",
          fastMode: true,
        },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(picker().textContent).toContain("Claude Opus");
    expect(picker().textContent).toContain("Xhigh");
    expect(picker().textContent).toContain("Fast");

    await fixture.user.click(picker());
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    await fixture.user.click(
      screen.getByRole("button", { name: "Deep review Max, Fast, anthropic/claude-opus" }),
    );
    await waitFor(() => expect(applyConfiguration).toHaveBeenCalledTimes(2));
    expect(applyConfiguration).toHaveBeenLastCalledWith(
      {
        sessionId: "first",
        configuration: expect.objectContaining({
          provider: "anthropic",
          modelId: "claude-opus",
          thinkingLevel: "max",
          fastMode: true,
        }),
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(picker().textContent).toContain("Deep review");
    expect(picker().textContent).toContain("Max");
    expect(picker().textContent).toContain("Fast");
    await fixture.user.click(picker());
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    expect(
      screen
        .getByRole("button", { name: "Deep review Max, Fast, anthropic/claude-opus" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(list).not.toHaveBeenCalled();
  });

  it("lists the utility model last among presets and applies it as a selectable configuration", async () => {
    const catalog = [opus, gpt];
    let snapshot: ConversationSnapshot = {
      ...configurationSnapshot("first", catalog),
      thinkingLevel: preset.thinkingLevel,
      fastMode: preset.fastMode,
      preset: { id: preset.id },
    };
    const applyConfiguration = vi.fn<Client["sessionChats"]["applyConfiguration"]>(
      async ({ configuration }) => {
        const model = catalog.find(
          (candidate) =>
            candidate.provider === configuration.provider && candidate.id === configuration.modelId,
        )!;
        snapshot = {
          ...configurationSnapshot("first", [
            model,
            ...catalog.filter((candidate) => candidate !== model),
          ]),
          thinkingLevel: configuration.thinkingLevel,
          fastMode: configuration.fastMode,
          preset: configuration.preset,
        };
        fixture.publish(snapshot);
      },
    );
    const setThinkingLevel = vi.fn<Client["sessionChats"]["setThinkingLevel"]>(
      async ({ level }) => {
        snapshot = { ...snapshot, thinkingLevel: level };
        fixture.publish(snapshot);
      },
    );
    using fixture = renderChatConfiguration({
      models: catalog,
      presets: [preset],
      utilityModel: { provider: "openai", modelId: "gpt-5", thinkingLevel: "medium" },
      client: { sessionChats: { applyConfiguration, setThinkingLevel } },
    });
    fixture.publish(snapshot);
    expect(picker().textContent).toContain("Deep review");
    const presetEntries = async () => {
      await fixture.user.click(picker());
      await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
      const group = within(screen.getByRole("region", { name: "Model presets" }));
      return {
        all: group.getAllByRole("button"),
        deepReview: group.getByRole("button", {
          name: "Deep review Max, Fast, anthropic/claude-opus",
        }),
        utility: group.getByRole("button", { name: "Utility Medium, openai/gpt-5" }),
      };
    };

    let entries = await presetEntries();
    // Each preset also has a button for making it the default; the utility model does not.
    expect(entries.all).toHaveLength(3);
    expect(entries.all[0]).toBe(entries.deepReview);
    expect(entries.all[2]).toBe(entries.utility);
    expect(entries.deepReview.getAttribute("aria-current")).toBe("page");
    expect(entries.utility.getAttribute("aria-current")).toBeNull();

    await fixture.user.type(screen.getByLabelText("Search presets and models"), "med utlity");
    expect(
      screen.queryByRole("button", { name: "Deep review Max, Fast, anthropic/claude-opus" }),
    ).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Utility Medium, openai/gpt-5" }));
    await waitFor(() => expect(applyConfiguration).toHaveBeenCalledOnce());
    expect(applyConfiguration).toHaveBeenCalledWith(
      {
        sessionId: "first",
        configuration: {
          provider: "openai",
          modelId: "gpt-5",
          thinkingLevel: "medium",
          fastMode: false,
        },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(picker().textContent).toContain("GPT-5");
    expect(picker().textContent).toContain("Medium");
    expect(picker().textContent).not.toContain("Fast");

    entries = await presetEntries();
    expect(entries.utility.getAttribute("aria-current")).toBe("page");
    expect(entries.deepReview.getAttribute("aria-current")).toBeNull();
    await fixture.user.click(picker());

    // Same model at another reasoning level no longer matches the utility configuration.
    await fixture.user.click(picker());
    await fixture.user.selectOptions(screen.getByLabelText("Effort"), "high");
    await fixture.user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(setThinkingLevel).toHaveBeenCalledOnce());
    entries = await presetEntries();
    expect(entries.utility.getAttribute("aria-current")).toBeNull();
    expect(entries.deepReview.getAttribute("aria-current")).toBeNull();
  });

  it("finds a model by a misspelled search, applies the top result and shows it on reopening", async () => {
    const astra = configurationModel({ id: "gpt-6.3-astra", name: "GPT-6.3 Astra" });
    const older = configurationModel({ id: "gpt-6.2-astra", name: "GPT-6.2 Astra" });
    using fixture = renderChatConfiguration({
      deferred: true,
      client: { models: { list: async () => [gpt, older, astra] } },
    });
    await fixture.user.click(picker());
    const dialog = within(await screen.findByRole("dialog", { name: "Model configuration" }));
    const search = await dialog.findByLabelText<HTMLInputElement>("Search presets and models");
    const rows = () =>
      within(dialog.getByRole("region", { name: "Models" }))
        .getAllByRole("button")
        .map((row) => row.textContent);
    await dialog.findByRole("button", { name: "GPT-6.3 Astra gpt-6.3-astra" });
    const browseOrder = dialog
      .getAllByRole("button", { name: /^GPT-/ })
      .map((row) => row.textContent);
    await fixture.user.type(search, "6-3 ASRTA");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("GPT-6.3 Astra");
    await fixture.user.clear(search);
    expect(dialog.getAllByRole("button", { name: /^GPT-/ }).map((row) => row.textContent)).toEqual(
      browseOrder,
    );
    await fixture.user.type(search, "Astra 6.3");
    await fixture.user.click(
      within(dialog.getByRole("region", { name: "Models" })).getAllByRole("button")[0]!,
    );
    await fixture.user.click(dialog.getByRole("button", { name: "Apply" }));
    expect(screen.queryByRole("dialog", { name: "Model configuration" })).toBeNull();
    expect(picker().textContent).toContain("GPT-6.3 Astra");
    await fixture.user.click(picker());
    expect(
      within(screen.getByRole("dialog", { name: "Model configuration" })).getByText(
        /gpt-6\.3-astra$/,
      ),
    ).toBeDefined();
  });

  it("shares deferred catalog loading across repeated picker opens", async () => {
    const loading = deferred<readonly ModelOption[]>();
    const list = vi.fn<Client["models"]["list"]>(() => loading.promise);
    using fixture = renderChatConfiguration({ deferred: true, client: { models: { list } } });

    await submit(fixture.user, "/model openai/gpt-5");
    expect(picker().textContent).toContain("gpt-5");
    expect(list).not.toHaveBeenCalled();
    await fixture.user.click(picker());
    await waitFor(() => expect(list).toHaveBeenCalledOnce());
    await fixture.user.click(picker());
    await fixture.user.click(picker());
    expect(list).toHaveBeenCalledOnce();
    await act(async () => loading.resolve([gpt, locked]));
    expect(picker().textContent).toContain("GPT-5");
    await fixture.user.click(screen.getByRole("button", { name: "Change model" }));
    expect(screen.getByRole("button", { name: "GPT-5 gpt-5" })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Disconnected model/ })).toBeNull();
    await fixture.user.click(picker());
    await fixture.user.click(picker());
    expect(list).toHaveBeenCalledOnce();
  });

  it("carries edited preset choices through a local model command into the first prompt", async () => {
    const list = vi.fn<Client["models"]["list"]>(async () => [gpt, opus, locked]);
    const start = vi.fn<Client["projectSessions"]["start"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000001"),
    );
    const applyConfiguration = vi.fn<Client["sessionChats"]["applyConfiguration"]>(
      async () => undefined,
    );
    using fixture = renderChatConfiguration({
      deferred: true,
      presets: [preset],
      client: {
        models: { list },
        projectSessions: { start },
        sessionChats: { applyConfiguration },
      },
    });

    await fixture.user.click(picker());
    await fixture.user.click(
      screen.getByRole("button", { name: "Deep review Max, Fast, anthropic/claude-opus" }),
    );
    expect(picker().textContent).toContain("Deep review");
    expect(picker().textContent).toContain("Max");
    expect(picker().textContent).toContain("Fast");
    expect(list).toHaveBeenCalledOnce();
    await fixture.user.click(picker());
    await fixture.user.selectOptions(await screen.findByLabelText("Effort"), "high");
    await fixture.user.click(screen.getByRole("button", { name: "Apply" }));
    expect(list).toHaveBeenCalledOnce();
    await fixture.user.click(picker());
    await fixture.user.click(screen.getByRole("switch", { name: "Fast mode" }));
    expect(screen.getByRole("switch", { name: "Fast mode" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    // Nothing changes until it is applied.
    expect(picker().textContent).toContain("Fast");
    await fixture.user.click(screen.getByRole("button", { name: "Apply" }));
    expect(picker().textContent).not.toContain("Fast");
    expect(list).toHaveBeenCalledOnce();
    await submit(fixture.user, "/model openai/gpt-5");
    expect(picker().textContent).toContain("GPT-5");
    expect(picker().textContent).toContain("High");
    expect(start).not.toHaveBeenCalled();
    expect(applyConfiguration).not.toHaveBeenCalled();

    await submit(fixture.user, "Implement the API");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "first",
        workingDirectory: "/project",
        text: "Implement the API",
        configuration: {
          provider: "openai",
          modelId: "gpt-5",
          thinkingLevel: "high",
          fastMode: false,
        },
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(applyConfiguration).not.toHaveBeenCalled();
  });

  it("continues a session whose saved model is unavailable on another model", async () => {
    const list = vi.fn<Client["models"]["list"]>(async () => [gpt]);
    const applyConfiguration = vi.fn<Client["sessionChats"]["applyConfiguration"]>(
      async () => undefined,
    );
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000001"),
    );
    using fixture = renderChatConfiguration({
      client: { models: { list }, sessionChats: { applyConfiguration, prompt } },
    });
    const message = "Selected model openai/retired is unavailable.";
    act(() => {
      applyConversationUpdate(fixture.conversation, {
        _tag: "ModelUnavailable",
        revision: 1,
        message,
      });
      applyConversationLifecycle(fixture.conversation, {
        _tag: "ModelUnavailable",
        sessionId: "first",
        message,
      });
    });
    expect(screen.getByText(message, { exact: true })).toBeTruthy();

    await fixture.user.click(picker());
    await fixture.user.click(await screen.findByRole("button", { name: "GPT-5 gpt-5" }));
    await fixture.user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(applyConfiguration).toHaveBeenCalledOnce());

    // The lifecycle reconnects a moment later; until then the message waits.
    await submit(fixture.user, "Carry on");
    expect(prompt).not.toHaveBeenCalled();
    act(() =>
      applyConversationLifecycle(fixture.conversation, {
        _tag: "Runtime",
        sessionId: "first",
        ready: true,
        streaming: false,
        activeTurnIds: [],
      }),
    );
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(prompt.mock.calls[0]![0]).toMatchObject({ sessionId: "first", text: "Carry on" });
  });

  it.each([
    { outcome: "sends once the new model runs", fails: false },
    { outcome: "keeps the message when the change fails", fails: true },
  ])(
    "waits for a model change that repairs the session and $outcome",
    async ({ fails }: { fails: boolean }) => {
      const change = Promise.withResolvers<undefined>();
      const applyConfiguration = vi.fn<Client["sessionChats"]["applyConfiguration"]>(
        () => change.promise,
      );
      const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
        TurnId.make("10000000-0000-4000-8000-000000000001"),
      );
      using fixture = renderChatConfiguration({
        client: {
          models: { list: async () => [gpt] },
          sessionChats: { applyConfiguration, prompt },
        },
      });
      act(() => {
        fixture.conversation.lifecycleObserved = true;
        fixture.conversation.lifecycleError = "Selected model openai/retired is unavailable.";
      });

      await fixture.user.click(picker());
      await fixture.user.click(await screen.findByRole("button", { name: "GPT-5 gpt-5" }));
      await fixture.user.click(screen.getByRole("button", { name: "Apply" }));
      await waitFor(() => expect(applyConfiguration).toHaveBeenCalledOnce());
      await submit(fixture.user, "Carry on");
      expect(screen.queryByText(/openai\/retired is unavailable/)).toBeNull();

      if (fails) {
        await act(async () => change.reject(new Error("The model change failed.")));
        await waitFor(() =>
          expect(screen.getByRole("combobox", { name: "Message" }).textContent).toContain(
            "Carry on",
          ),
        );
        expect(prompt).not.toHaveBeenCalled();
        return;
      }
      await act(async () => {
        change.resolve(undefined);
        applyConversationLifecycle(fixture.conversation, {
          _tag: "Runtime",
          sessionId: "first",
          ready: true,
          streaming: false,
          activeTurnIds: [],
        });
      });
      await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
      expect(prompt.mock.calls[0]![0]).toMatchObject({ sessionId: "first", text: "Carry on" });
    },
  );
});
