import { rm } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { dictationFixture } from "./fixtures/dictation";
import { fixtureTextReply, startFixtureModelServer } from "./fixtures/fixture-model";
import { openSession } from "./fixtures/workspace-navigation";
import type { ComposerInputElement } from "../../src/renderer/lib/composer-input-element";
import { serializeModelReference } from "../../src/contracts/model-presets/model-reference";
import { withSystemClipboard } from "./clipboard-harness";

const modelToken = serializeModelReference({
  provider: "anthropic",
  modelId: "fixture",
  thinkingLevel: "off",
  fastMode: false,
});

test("ordinary composer supports typing, deletion, cut/paste and replacement undo/redo", async () => {
  const { root, launch } = await dictationFixture();
  const application = await launch();
  try {
    const page = await application.firstWindow();
    const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await composer.click();
    await composer.pressSequentially("Keep this draft");
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Keep this draft");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await composer.press("Backspace");
    await expect(composer).toHaveValue("Keep this draf");
    await composer.press("ControlOrMeta+z");
    await expect(composer).toHaveValue("Keep this draft");
    await composer.press("ControlOrMeta+Shift+z");
    await expect(composer).toHaveValue("Keep this draf");
    await composer.press("ControlOrMeta+a");
    await withSystemClipboard(application, async () => {
      await composer.press("ControlOrMeta+x");
      await expect(composer).toHaveValue("");
      await composer.press("ControlOrMeta+z");
      await expect(composer).toHaveValue("Keep this draf");
      await composer.press("ControlOrMeta+Shift+z");
      await expect(composer).toHaveValue("");
      await composer.press("ControlOrMeta+v");
      await expect(composer).toHaveValue("Keep this draf");
    });
    await composer.press("ControlOrMeta+z");
    await expect(composer).toHaveValue("");
    await composer.pressSequentially("Original");
    await composer.press("ControlOrMeta+z");
    await expect(composer).toHaveValue("");
    await composer.press("ControlOrMeta+Shift+z");
    await expect(composer).toHaveValue("Original");
    await composer.press("ControlOrMeta+a");
    await composer.pressSequentially("Replaced");
    await composer.press("ControlOrMeta+z");
    await expect(composer).toHaveValue("Original");
    await composer.press("ControlOrMeta+Shift+z");
    await expect(composer).toHaveValue("Replaced");
    // A different conversation gets neither this input's text nor its undo stack.
    await page.getByRole("button", { name: "Open Project Chat for project", exact: true }).click();
    const projectInput = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
    await projectInput.click();
    await projectInput.press("ControlOrMeta+z");
    await expect(projectInput).toHaveValue("");
    await projectInput.pressSequentially("Project draft");
    await projectInput.press("ControlOrMeta+z");
    await expect(projectInput).toHaveValue("");
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await expect(composer).toHaveValue("Replaced");
  } finally {
    await application.close();
    await rm(root, { recursive: true, force: true });
  }
});

for (const references of [false, true]) {
  test(`composer retains IME composition and caret (${references ? "reference chips" : "plain text"})`, async () => {
    const { root, launch } = await dictationFixture({ modelReferences: references });
    const application = await launch();
    try {
      const page = await application.firstWindow();
      const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
      await expect(composer).toBeVisible({ timeout: 20_000 });
      const prefix = references ? modelToken + " Before " : "Before ";
      await composer.fill(prefix);
      await composer.focus();
      // Meta+End scrolls rather than moving the caret in macOS contenteditables.
      // Use the composer's shared selection API for both editable implementations.
      await composer.evaluate((element, end) => {
        (element as HTMLTextAreaElement).setSelectionRange(end, end);
      }, prefix.length);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
      await composer.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
      const value = () => composer.evaluate((element) => Reflect.get(element, "value") as string);
      await expect.poll(value).toBe(prefix + "に");
      await cdp.send("Input.imeSetComposition", {
        text: "日本",
        selectionStart: 2,
        selectionEnd: 2,
      });
      await cdp.send("Input.insertText", { text: "日本" });
      await expect.poll(value).toBe(prefix + "日本");
      await expect(composer).toBeFocused();
      await composer.pressSequentially(" after");
      await expect.poll(value).toBe(prefix + "日本 after");
      expect(
        await composer.evaluate((element) => [
          Reflect.get(element, "selectionStart"),
          Reflect.get(element, "selectionEnd"),
        ]),
      ).toEqual([prefix.length + 8, prefix.length + 8]);
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await cdp.detach();
    } finally {
      await application.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("model-reference input undo covers cut, paste, replacement and redo", async () => {
  const { root, launch } = await dictationFixture({ modelReferences: true });
  const application = await launch();
  try {
    const page = await application.firstWindow();
    const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    const original = modelToken + " Original";
    await composer.fill(original);
    const chip = composer.getByRole("button", { name: /Edit model reference/ });
    await expect(chip).toBeVisible();
    await chip.focus();
    await page.keyboard.press("ControlOrMeta+z");
    // The shortcut bubbles through the composer but the chip, not the editor, has focus.
    await expect(chip).toBeFocused();
    await expect(composer).toContainText("Original");

    await composer.focus();
    await composer.evaluate((element: ComposerInputElement, end) => {
      element.setSelectionRange(0, end, "backward");
    }, original.length);
    await withSystemClipboard(application, async () => {
      await composer.press("ControlOrMeta+x");
      await expect(composer).toHaveText("");
      await composer.press("ControlOrMeta+z");
      await expect(chip).toBeVisible();
      expect(
        await composer.evaluate((element: ComposerInputElement) => [
          element.value,
          element.selectionStart,
          element.selectionEnd,
          element.selectionDirection,
        ]),
      ).toEqual([original, 0, original.length, "backward"]);
      await composer.press("ControlOrMeta+Shift+z");
      await expect(composer).toHaveText("");
      await composer.press("ControlOrMeta+v");
      await expect(composer).toContainText("Original");
    });
    await composer.press("ControlOrMeta+z");
    await expect(composer).toHaveText("");
    await composer.pressSequentially("A replacement");
    await composer.press("ControlOrMeta+a");
    await composer.pressSequentially("Different");
    await composer.press("ControlOrMeta+z");
    await expect(composer).toHaveText("A replacement");
    await composer.press("ControlOrMeta+Shift+z");
    await expect(composer).toHaveText("Different");
    await composer.press("Backspace");
    await composer.press("ControlOrMeta+z");
    await expect(composer).toHaveText("Different");
    await composer.press("ControlOrMeta+Shift+z");
    await expect(composer).toHaveText("Differen");
  } finally {
    await application.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("committed dictation undoes as one edit and cannot be recovered after Send", async () => {
  test.setTimeout(60_000);
  const server = await startFixtureModelServer({
    assistant: () => fixtureTextReply("Received the draft."),
  });
  try {
    // Voice Send opts into pause-delimited utterances. We never speak its send phrase.
    const { root, configure, launch } = await dictationFixture({
      dictationEnabled: true,
      voiceSend: true,
      silentOutput: true,
      providerUrl: server.baseUrl,
    });
    try {
      await configure({ ready: true, speech: false, text: "" });
      const application = await launch();
      try {
        const page = await application.firstWindow();
        await openSession(page, "Explain this");
        const composer = page.getByRole("combobox", { name: "Message", exact: true });
        await expect(composer).toBeVisible({ timeout: 20_000 });
        await composer.click();
        await expect(page.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
        const original = "Important original draft";
        await composer.pressSequentially(original);
        await composer.press(process.platform === "darwin" ? "Meta+Shift+ArrowLeft" : "Shift+Home");
        const selection = () =>
          composer.evaluate((element: HTMLTextAreaElement) => [
            element.selectionStart,
            element.selectionEnd,
            element.selectionDirection,
          ]);
        expect(await selection()).toEqual([0, original.length, "backward"]);

        await configure({ ready: true, speech: true, text: "Replacement" });
        await expect(composer).toHaveValue("Replacement");
        await configure({ ready: true, speech: true, text: "Replacement almost" });
        await expect(composer).toHaveValue("Replacement almost");
        const final = "Replacement complete.";
        await configure({
          ready: true,
          speech: false,
          text: "Replacement almost",
          finalText: final,
        });
        await expect(composer).toHaveValue(final);
        await configure({ ready: true, speech: false, text: "" });

        await composer.press("ControlOrMeta+z");
        await expect(composer).toHaveValue(original);
        await expect(composer).toBeFocused();
        expect(await selection()).toEqual([0, original.length, "backward"]);
        await composer.press("ControlOrMeta+z");
        await expect(composer).toHaveValue("");
        await composer.press("ControlOrMeta+Shift+z");
        await expect(composer).toHaveValue(original);
        await composer.press("ControlOrMeta+Shift+z");
        await expect(composer).toHaveValue(final);
        expect((await selection()).slice(0, 2)).toEqual([final.length, final.length]);

        // Keep a redo entry at submission as well, then prove both stacks were cleared.
        await composer.pressSequentially(" Not sent.");
        await composer.press("ControlOrMeta+z");
        await expect(composer).toHaveValue(final);
        await page.getByRole("button", { name: "Send", exact: true }).click();
        await expect(page.getByText("Received the draft.", { exact: true })).toBeVisible();
        expect(server.assistantRequests).toHaveLength(1);
        expect(server.assistantRequests[0]).toContain(final);
        expect(server.assistantRequests[0]).not.toContain("Not sent.");
        await expect(composer).toHaveValue("");
        await composer.focus();
        await page.keyboard.press("ControlOrMeta+z");
        await expect(composer).toHaveValue("");
        await page.keyboard.press("ControlOrMeta+Shift+z");
        await expect(composer).toHaveValue("");
        await composer.pressSequentially("Next draft");
        await composer.press("ControlOrMeta+z");
        await expect(composer).toHaveValue("");
        await composer.press("ControlOrMeta+Shift+z");
        await expect(composer).toHaveValue("Next draft");
      } finally {
        await application.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  } finally {
    await server.close();
  }
});
