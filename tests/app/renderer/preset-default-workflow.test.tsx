/** @vitest-environment jsdom */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TemporaryModelDefault } from "../../../src/contracts/application/application-data";
import type { ModelPreset } from "../../../src/contracts/conversations/session-contract";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { clockTime } from "../../../src/renderer/lib/preset-default-label";
import {
  configurationModel,
  configurationSnapshot,
  renderChatConfiguration,
} from "./chat-configuration-workflow-fixture";

const model = configurationModel({ fastMode: true });
const preset = (index: number, name: string, fastMode = false): ModelPreset => ({
  id: `00000000-0000-4000-8000-00000000000${index}`,
  name,
  provider: model.provider,
  modelId: model.id,
  thinkingLevel: "medium",
  fastMode,
});
const fast = preset(1, "GPT Fast", true);
const plain = preset(2, "GPT");
const deep = preset(3, "Deep");
const presets = [fast, plain, deep];
const morning = new Date(2026, 11, 23, 10, 40);
const afternoon = new Date(2026, 11, 23, 15, 40);
const untilAfternoon = `Default until ${clockTime(afternoon)}`;

const setup = () => {
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("intentional-send"),
  );
  const applyConfiguration = vi.fn<Client["sessionChats"]["applyConfiguration"]>(
    async ({ configuration }) => {
      fixture.publish({
        ...configurationSnapshot("first", [model]),
        thinkingLevel: configuration.thinkingLevel,
        fastMode: configuration.fastMode,
        preset: configuration.preset,
      });
    },
  );
  const setTemporaryDefaults = vi.fn<Client["modelPresets"]["setTemporaryDefaults"]>(
    async ({ defaults }) => ({ presets, defaultPresetId: fast.id, temporaryDefaults: defaults }),
  );
  const setDefault = vi.fn<Client["modelPresets"]["setDefault"]>(async (id) => ({
    presets,
    defaultPresetId: id,
  }));
  const fixture = renderChatConfiguration({
    models: [model],
    presets,
    defaultPresetId: fast.id,
    client: {
      sessionChats: { applyConfiguration, prompt },
      modelPresets: { setTemporaryDefaults, setDefault },
    },
  });
  const { user } = fixture;
  const openPicker = () => user.click(screen.getByRole("button", { name: "Model configuration" }));
  return {
    fixture,
    prompt,
    user,
    applyConfiguration,
    setTemporaryDefaults,
    setDefault,
    openPicker,
    async openList() {
      await openPicker();
      await user.click(screen.getByRole("button", { name: "Change model" }));
      // The list focuses its search box on the next frame.
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByLabelText("Search presets and models")),
      );
    },
    menuItem: (name: RegExp) => within(screen.getByRole("menu")).getByRole("menuitem", { name }),
    saved: (): readonly TemporaryModelDefault[] | undefined =>
      setTemporaryDefaults.mock.calls.at(-1)?.[0].defaults,
    [Symbol.dispose]: () => fixture[Symbol.dispose](),
  };
};

const defaultButton = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  // Only the date is fake, so interactions and the expiry check keep running.
  vi.useFakeTimers({ toFake: ["Date"], now: morning });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Default presets in the model picker", () => {
  it("switches the chat and the default together, and removes a default without touching the chat", async () => {
    using test = setup();
    await test.openList();
    expect(screen.getByText("Default")).toBeDefined();
    await test.user.click(defaultButton("GPT: Use as default"));
    expect(test.menuItem(/For 5 hours/).textContent).toContain("3:40");
    await test.user.click(test.menuItem(/For 5 hours/));

    expect(screen.queryByRole("dialog", { name: "Model configuration" })).toBeNull();
    await waitFor(() => expect(test.applyConfiguration).toHaveBeenCalledOnce());
    expect(test.applyConfiguration.mock.calls[0]?.[0].configuration.preset?.id).toBe(plain.id);
    expect(test.saved()).toEqual([{ presetId: plain.id, until: afternoon.toISOString() }]);

    await test.openList();
    expect(defaultButton("GPT Fast: Go-to")).toBeDefined();
    await test.user.click(defaultButton(`GPT: ${untilAfternoon}`));
    await test.user.click(test.menuItem(/Remove/));
    await waitFor(() => expect(test.saved()).toEqual([]));
    expect(defaultButton("GPT: Use as default")).toBeDefined();
    expect(test.applyConfiguration).toHaveBeenCalledOnce();
  });

  it("stacks defaults and returns to the one underneath when the first expires", async () => {
    using test = setup();
    await test.openList();
    await test.user.click(defaultButton("GPT: Use as default"));
    await test.user.click(test.menuItem(/Until tomorrow/));
    await test.openList();
    await test.user.click(defaultButton("Deep: Use as default"));
    await test.user.click(test.menuItem(/For 5 hours/));
    await waitFor(() =>
      expect(test.saved()?.map((entry) => entry.presetId)).toEqual([deep.id, plain.id]),
    );

    await test.openList();
    expect(defaultButton(`Deep: ${untilAfternoon}`)).toBeDefined();
    expect(defaultButton("GPT: Then until tomorrow")).toBeDefined();
    vi.setSystemTime(afternoon);
    await waitFor(() => expect(defaultButton("GPT: Default until tomorrow")).toBeDefined(), {
      timeout: 3_000,
    });
    expect(defaultButton("Deep: Use as default")).toBeDefined();
  });

  it("makes the model a chat already uses the default without reapplying it", async () => {
    using test = setup();
    await test.openList();
    await test.user.click(screen.getByRole("button", { name: /^Deep Medium/ }));
    await waitFor(() => expect(test.applyConfiguration).toHaveBeenCalledOnce());
    expect(test.setTemporaryDefaults).not.toHaveBeenCalled();

    await test.openPicker();
    await test.user.click(defaultButton("Deep: Use as default"));
    await test.user.click(test.menuItem(/Until I switch back/));
    expect(test.saved()).toEqual([{ presetId: deep.id }]);
    await test.openPicker();
    await test.user.click(defaultButton("Deep: Default for now"));
    await test.user.click(test.menuItem(/Make it my go-to/));
    await waitFor(() => expect(test.setDefault).toHaveBeenCalledWith(deep.id, expect.anything()));
    expect(test.applyConfiguration).toHaveBeenCalledOnce();
  });

  it.each(["click", "Enter"])(
    "keeps the draft out of dictation finalization and send when submitting a custom default by %s",
    async (action) => {
      using test = setup();
      using prepare = vi.spyOn(test.fixture.dictationStore, "prepareSubmission");
      const message = screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
      await test.user.type(message, "Unsent draft");
      await test.openList();
      await test.user.click(defaultButton("GPT: Use as default"));
      await test.user.click(test.menuItem(/Until a time/));
      const dialog = within(screen.getByRole("dialog", { name: /Default for new sessions/ }));
      const date = dialog.getByLabelText("Date");
      const submitDate = async (value: string) => {
        await test.user.clear(date);
        await test.user.type(date, value);
        if (action === "Enter") await test.user.keyboard("{Enter}");
        else await test.user.click(dialog.getByRole("button", { name: "Use as default" }));
      };

      await submitDate("2026-12-01");
      expect(dialog.getByRole("alert").textContent).toContain("future");
      expect(test.setTemporaryDefaults).not.toHaveBeenCalled();
      expect(test.applyConfiguration).not.toHaveBeenCalled();
      expect(prepare).not.toHaveBeenCalled();
      expect(test.prompt).not.toHaveBeenCalled();
      expect(message.value).toBe("Unsent draft");

      await submitDate("2026-12-23");
      await waitFor(() => expect(test.applyConfiguration).toHaveBeenCalledOnce());
      expect(test.saved()).toEqual([{ presetId: plain.id, until: afternoon.toISOString() }]);
      expect(prepare).not.toHaveBeenCalled();
      expect(test.prompt).not.toHaveBeenCalled();
      expect(message.value).toBe("Unsent draft");

      await test.user.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(test.prompt).toHaveBeenCalledOnce());
      expect(test.prompt.mock.calls[0]?.[0].text).toBe("Unsent draft");
      expect(prepare).toHaveBeenCalledOnce();
    },
  );

  it("closes only the menu on Escape", async () => {
    using test = setup();
    await test.openList();
    await test.user.click(defaultButton("GPT: Use as default"));
    // The list must not take focus back a frame after it opened.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true);
    await test.user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(defaultButton("GPT: Use as default"));

    await test.user.keyboard("{Enter}");
    expect(test.menuItem(/Until a time/)).toBeDefined();
  });
});
