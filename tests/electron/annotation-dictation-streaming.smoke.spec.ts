import { rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { expect, test } from "@playwright/test";
import { dictationFixture } from "./fixtures/dictation";
import { showSessions } from "./fixtures/workspace-navigation";

// Real renderer, RPC and audio worklet; fake microphone and scripted recognizer.
// This verifies capture ownership/lifecycle, not real speech recognition quality.
test("unrelated streaming preserves annotation focus, capture and user mute", () =>
  runStream(false));
test("selects streaming words mid-drag and keeps annotation speech out of the composer", () =>
  runStream(true));

async function runStream(selectStream: boolean) {
  test.setTimeout(90_000);
  let stream: ServerResponse | undefined;
  const requests: string[] = [];
  const chunk = (content: string, finish: string | null = null) =>
    `data: ${JSON.stringify({
      id: "annotation-stream",
      object: "chat.completion.chunk",
      created: 0,
      model: "fixture",
      choices: [{ index: 0, delta: { content }, finish_reason: finish }],
    })}\n\n`;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const data of request) body += data;
    requests.push(body);
    stream = response;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(chunk("Unrelated stream"));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture server unavailable");
  const { root, sessionId, configure, launch } = await dictationFixture({
    dictationEnabled: true,
    preventAutomaticRefocus: !selectStream,
    providerUrl: `http://127.0.0.1:${address.port}/v1`,
  });
  await configure({ ready: true, speech: false, text: "" });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    expect(page.url()).toMatch(/^file:/);
    const sessions = await showSessions(page);
    await sessions
      .locator(`.session-item[data-session-id="${sessionId}"] .session-row > button`)
      .click();
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await composer.click();
    await composer.pressSequentially("Stream while I annotate.");
    await expect(composer).toHaveValue("Stream while I annotate.");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await composer.press("Enter");
    await expect(page.getByText("Unrelated stream", { exact: true })).toBeVisible();

    if (selectStream) {
      let output = "Unrelated stream";
      const append = async (suffix: string) => {
        stream!.write(chunk(suffix));
        output += suffix;
        await expect(page.getByText(output, { exact: true })).toBeVisible();
      };
      await append(" these exact words here");
      const prose = page.getByText(/^Unrelated stream/);
      const selection = () => page.evaluate(() => window.getSelection()?.toString());
      const pill = page.getByRole("group", { name: "Text selection" });
      const points = await prose.evaluate((element) => {
        const text = element.firstChild!;
        return ["these", "these exact", "these exact words"].map((phrase) => {
          const range = document.createRange();
          const start = text.textContent!.indexOf(phrase);
          range.setStart(text, start);
          range.setEnd(text, start + phrase.length);
          const rect = range.getBoundingClientRect();
          return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
        });
      });
      const [start, middle, end] = points;
      await page.mouse.move(start!.left, start!.y);
      await page.mouse.down();
      await append(" before movement");
      await page.mouse.move(middle!.right, middle!.y, { steps: 5 });
      await expect.poll(selection).toBe("these exact");
      await append(" during drag");
      expect(await selection()).toBe("these exact");
      await expect(pill).toHaveCount(0);
      await page.mouse.move(end!.right, end!.y, { steps: 4 });
      await page.mouse.up();
      const quote = "these exact words";
      expect(await selection()).toBe(quote);
      await append(" after release");
      expect(await selection()).toBe(quote);
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      await append(" cleared");
      expect(await selection()).toBe("");
      await expect(pill).toHaveCount(0);
      await page.mouse.move(end!.right, end!.y);
      await page.mouse.down();
      await page.mouse.move(start!.left, start!.y, { steps: 6 });
      await page.mouse.up();
      await append(" backwards");
      expect(await selection()).toBe(quote);
      expect(await page.evaluate(() => window.getSelection()?.direction)).toBe("backward");
      const scrollTop = () =>
        prose.evaluate((node) => node.closest("[data-transcript-selection-owner]")!.scrollTop);
      const before = await scrollTop();
      await append(" more output".repeat(200));
      expect(await selection()).toBe(quote);
      expect(await scrollTop()).toBe(before);
      await pill.getByRole("button", { name: "Add annotation" }).click();
      const draft = page.getByLabel("Annotation comment", { exact: true });
      await expect(draft).toBeFocused();
      await configure({ ready: true, speech: true, text: "Comment" });
      await expect(draft).toHaveValue("Comment");
      await configure({
        ready: true,
        speech: true,
        text: "Comment",
        finalText: "Comment final words",
      });
      await draft.press("Enter");
      await expect(draft).toHaveCount(0);
      await expect(composer).not.toBeFocused();
      await configure({ ready: true, speech: true, text: "Late annotation speech" });
      await append(" after submission");
      await expect(composer).not.toBeFocused();
      await expect(page.locator('[data-slot="dictation-indicator"]')).toHaveCount(0);
      await page.getByRole("button", { name: "View 1 annotation", exact: true }).click();
      await expect(page.locator("blockquote")).toHaveText(quote);
      await expect(page.getByText("Comment final words", { exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(composer).toHaveValue("");
      await configure({ ready: true, speech: false, text: "" });
      await composer.click();
      await expect(composer).toBeFocused();
      await configure({ ready: true, speech: true, text: "Intentional prompt" });
      await expect(composer).toHaveValue("Intentional prompt");
      return;
    }

    // Use native DOM selection and the real menu construction, replacing only its OS popup.
    await app.evaluate(({ Menu }) => {
      const build = Menu.buildFromTemplate.bind(Menu);
      Menu.buildFromTemplate = (template) => {
        const menu = build(template);
        menu.popup = (options) => {
          const item = menu.items.find((item) => item.label === "Add annotation");
          if (!item) throw new Error("Annotation action missing");
          item.click(item, options.window!, { triggeredByAccelerator: false });
          options.callback?.();
        };
        return menu;
      };
    });
    const prose = page.getByText("Inspect this implementation before changing it.", {
      exact: true,
    });
    await prose.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await prose.dispatchEvent("contextmenu", { bubbles: true, cancelable: true });
    const draft = page.getByLabel("Annotation comment", { exact: true });
    await expect(draft).toBeFocused();
    await draft.pressSequentially("Saved note");
    stream!.write(chunk(" during draft"));
    await expect(page.getByText("Unrelated stream during draft", { exact: true })).toBeVisible();
    await expect(draft).toBeFocused();
    await expect(draft).toHaveValue("Saved note");
    await draft.press("Enter");
    await page.getByRole("button", { name: "View annotation 1", exact: true }).click();
    const details = page.getByRole("dialog", { name: "Annotation details" });
    await details.getByRole("button", { name: "Edit annotation" }).click();
    const edit = page.getByLabel("Edit annotation comment", { exact: true });
    const indicator = details.locator('[data-slot="dictation-indicator"]');
    await expect(edit).toBeFocused();
    await expect(indicator).toHaveText("Listening");
    await edit.press("End");
    await edit.pressSequentially(" typed");
    await expect(edit).toHaveValue("Saved note typed");
    // Count no-op focus calls too: activeElement alone cannot detect effect cleanup churn.
    await edit.evaluate((element: HTMLTextAreaElement) => {
      const focus = element.focus.bind(element);
      element.dataset.focusCalls = "0";
      element.focus = (options) => {
        element.dataset.focusCalls = String(Number(element.dataset.focusCalls) + 1);
        focus(options);
      };
    });
    stream!.write(chunk(" during edit"));
    await expect(
      page.getByText("Unrelated stream during draft during edit", { exact: true }),
    ).toBeVisible();
    await expect(edit).toBeFocused();
    await expect(edit).toHaveAttribute("data-focus-calls", "0");
    await expect(indicator).toHaveText("Listening");
    await configure({ ready: true, speech: true, text: "Speech during streaming" });
    await expect(edit).toHaveValue("Saved note typed Speech during streaming");
    await configure({ ready: true, speech: false, text: "Speech during streaming" });

    const save = details.getByRole("button", { name: "Save annotation", exact: true });
    await save.focus();
    stream!.write(chunk(" while parked"));
    await expect(page.getByText(/Unrelated stream.*while parked/, { exact: true })).toBeVisible();
    await expect(save).toBeFocused();
    await expect(edit).toHaveAttribute("data-focus-calls", "0");
    await expect(indicator).toHaveText("Listening");
    // Pointer mute retains field ownership; later transcript updates must not unmute it.
    await edit.focus();
    await details.getByRole("button", { name: "Mute dictation", exact: true }).click();
    await expect(edit).toBeFocused();
    stream!.write(chunk(" while muted"));
    await expect(page.getByText(/Unrelated stream.*while muted/, { exact: true })).toBeVisible();
    await expect(details.getByRole("button", { name: "Unmute dictation" })).toBeVisible();
    await expect(edit).toHaveValue("Saved note typed Speech during streaming");
    stream!.end(chunk("", "stop") + "data: [DONE]\n\n");
    await save.click();
    await expect(edit).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(composer).not.toBeFocused();
    await expect(
      page.getByRole("button", { name: "View 1 annotation", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => requests.length).toBe(2);
    const comment = "Saved note typed Speech during streaming";
    expect(requests[1]!.split(comment)).toHaveLength(2);
    const sent = page.locator('[data-slot="sent-annotations"]');
    await expect(sent.locator("blockquote")).toHaveText([
      "Inspect this implementation before changing it.",
    ]);
    await expect(sent.locator("p")).toHaveText([comment]);
    await sent.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await sent.screenshot({ path: test.info().outputPath("sent-annotation.png") });
  } finally {
    stream?.end("data: [DONE]\n\n");
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((done, fail) =>
      server.close((error) => (error ? fail(error) : done())),
    );
    await rm(root, { recursive: true, force: true });
  }
}
