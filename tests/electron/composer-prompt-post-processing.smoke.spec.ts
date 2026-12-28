import { rm } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { dictationFixture } from "./fixtures/dictation";
import { fixtureTextReply, startFixtureModelServer } from "./fixtures/fixture-model";
import { openSession, openSettings } from "./fixtures/workspace-navigation";

/** The request also has recent messages. This is the one to clean up. */
const asks = (body: string, text: string) => {
  const message = JSON.stringify({ message: { text, comments: [] } }).slice(1, -1);
  return body.includes(JSON.stringify(message).slice(1, -1));
};

test("a queued prompt is processed in place without flashing in the transcript", async ({}, testInfo) => {
  const raw = "Um keep a backup";
  const cleaned = "Keep a backup.";
  const older = "An earlier follow-up";
  const later = "A later follow-up";
  const reply = Promise.withResolvers<string>();
  const calls: string[] = [];
  const server = await startFixtureModelServer({
    assistant: (_body, index) => (index === 0 ? undefined : fixtureTextReply("Received.")),
    postProcessPrompt: (body) => {
      const [text = "Start streaming now"] = [raw, older, later].filter((item) => asks(body, item));
      if (text === raw) {
        calls.push(raw);
        return reply.promise;
      }
      calls.push(text);
      return `<text>${text}</text>`;
    },
  });
  const { root, launch } = await dictationFixture({
    providerUrl: server.baseUrl,
    utilityModel: true,
  });
  try {
    const app = await launch();
    try {
      const page = await app.firstWindow();
      await openSession(page, "Explain this");
      await openSettings(page);
      await page.getByRole("button", { name: /Instructions & prompts/ }).click();
      await page.getByRole("switch", { name: "Post-process prompts on send" }).click();
      await page.getByRole("button", { name: "Back to chat", exact: true }).click();
      const composer = page.getByRole("combobox", { name: "Message", exact: true });
      const send = async (text: string) => {
        await composer.fill(text);
        await composer.press("Enter");
        await expect(composer).toHaveValue("");
      };
      await send("Start streaming now");
      await expect.poll(() => server.assistantRequests.length).toBe(1);
      server.write("Working on the first request…");
      await expect(page.getByText("Working on the first request…", { exact: true })).toBeVisible();
      await send(older);
      const queue = page.getByRole("list", { name: "Queued prompts" });
      await expect(
        queue.getByRole("button", { name: `Edit queued prompt: ${older}` }),
      ).toBeEnabled();
      // Observe insertions as well as the final DOM so a short-lived bubble still fails.
      const transcript = page.locator(".transcript");
      const monitor = await transcript.evaluateHandle(
        (element, watched) => {
          let flashed = false;
          const inspect = (records: MutationRecord[]) => {
            const containsPrompt = (text: string | null) =>
              watched.some((value) => text?.includes(value));
            flashed ||=
              containsPrompt(element.textContent) ||
              records.some(
                (record) =>
                  containsPrompt(record.oldValue) ||
                  Array.from(record.addedNodes).some((node) => containsPrompt(node.textContent)),
              );
          };
          const observer = new MutationObserver(inspect);
          observer.observe(element, {
            childList: true,
            subtree: true,
            characterData: true,
            characterDataOldValue: true,
          });
          return {
            finish: () => {
              inspect(observer.takeRecords());
              observer.disconnect();
              return flashed;
            },
          };
        },
        [raw, cleaned],
      );
      await send(raw);
      const viewRaw = page.getByRole("button", { name: `View queued message: ${raw}` });
      const row = queue.getByRole("listitem").filter({ has: viewRaw });
      await expect(row.getByRole("status")).toHaveText("Processing…");
      await expect(viewRaw).toHaveAccessibleDescription("Processing…");
      await expect(
        row.getByRole("button", { name: `Send now as steering: ${raw}` }),
      ).toBeDisabled();
      await expect(
        row.getByRole("button", { name: `Cancel queued message: ${raw}` }),
      ).toBeEnabled();
      await expect.poll(() => calls).toEqual(["Start streaming now", older, raw]);
      const processingRow = await row.elementHandle();
      await send(later);
      const queueLabels = () =>
        queue.getByRole("button", { name: /^View queued message:/ }).allTextContents();
      expect(await queueLabels()).toEqual([older, raw, later]);
      expect(server.assistantRequests).toHaveLength(1);
      const path = testInfo.outputPath("queued-prompt-processing.png");
      await page.screenshot({ path, animations: "disabled" });
      await testInfo.attach("queued-prompt-processing", { path, contentType: "image/png" });

      reply.resolve(`<text>${cleaned}</text>`);
      await expect(
        queue.getByRole("button", { name: `Edit queued prompt: ${later}` }),
      ).toBeEnabled();
      expect(await queueLabels()).toEqual([older, cleaned, later]);
      expect(
        await processingRow.evaluate(
          (element) => element.isConnected && element.textContent?.includes("Keep a backup."),
        ),
      ).toBe(true);
      expect(await monitor.evaluate((observer) => observer.finish())).toBe(false);
      expect(calls).toEqual(["Start streaming now", older, raw, later]);
      expect(server.assistantRequests).toHaveLength(1);

      server.release();
      await expect(transcript.getByText(cleaned, { exact: true })).toHaveCount(1);
      await expect(transcript.getByText(raw, { exact: true })).toHaveCount(0);
      await expect(queue).toHaveCount(0);
      await expect.poll(() => server.assistantRequests.length).toBe(4);
      expect(server.assistantRequests[2]).toContain(cleaned);
      expect(server.assistantRequests[2]).not.toContain(raw);
    } finally {
      await app.close();
    }
  } finally {
    reply.resolve("No tags");
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

for (const [kind, method, enabled, succeeds] of [
  ["typed", "Enter", true, true],
  ["mixed", "Send", true, true],
  ["dictated", "Enter", true, false],
  ["typed", "Send", false, false],
] as const) {
  test(`${kind} via ${method}: post-process only after acceptance (enabled: ${enabled})`, async ({}, testInfo) => {
    test.setTimeout(60_000);
    const reply = Promise.withResolvers<string>();
    const calls: string[] = [];
    const server = await startFixtureModelServer({
      assistant: () => fixtureTextReply("Received."),
      postProcessPrompt: (body) => {
        calls.push(body);
        return reply.promise;
      },
    });
    const { root, configure, launch } = await dictationFixture({
      dictationEnabled: kind !== "typed",
      providerUrl: server.baseUrl,
      utilityModel: true,
      theme: kind === "typed" ? "light" : "dark",
    });
    try {
      await configure({ ready: true, speech: false });
      const app = await launch();
      try {
        const page = await app.firstWindow();
        await openSession(page, "Explain this");
        await openSettings(page);
        const title = "Post-process prompts on send";
        await page.getByRole("button", { name: /Voice & Dictation/ }).click();
        await expect(page.getByRole("switch", { name: title })).toHaveCount(0);
        await page.getByRole("button", { name: /Instructions & prompts/ }).click();
        const setting = page.getByRole("switch", { name: title });
        await expect(setting).toHaveAttribute("aria-checked", "false");
        if (enabled) {
          await setting.click();
          await expect(setting).toHaveAttribute("aria-checked", "true");
        }
        const capture = async (name: string) => {
          const path = testInfo.outputPath(`${name}.png`);
          await page.screenshot({ path, animations: "disabled" });
          await testInfo.attach(name, { path, contentType: "image/png" });
        };
        if (kind === "typed" && enabled) await capture("prompts-setting");
        await page.getByRole("button", { name: "Back to chat", exact: true }).click();

        const composer = page.getByRole("combobox", { name: "Message", exact: true });
        const interim = "Um use JSON";
        const prefix = kind === "mixed" ? "Export request: " : "";
        const raw =
          kind === "typed" ? "hi there everyone" : prefix + "Um use JSON and keep backups.";
        const rewritten =
          kind === "typed" ? "Hi there, everyone!" : prefix + "Use JSON and keep backups.";
        await composer.click();
        if (kind === "typed") await composer.fill(raw);
        else {
          await expect(page.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
          await composer.pressSequentially(prefix);
          await configure({
            ready: true,
            speech: true,
            text: interim,
            finalText: "Um use JSON and keep backups.",
          });
          await expect(composer).toHaveValue(prefix + interim);
        }
        await expect(page.locator('[data-slot="dictation-cleanup"]')).toHaveCount(0);
        expect(calls).toEqual([]);
        if (method === "Enter") await composer.press("Enter");
        else await page.getByRole("button", { name: "Send", exact: true }).click();

        const messages = page.locator('[data-slot="message"]');
        const processing = messages.filter({
          has: page.getByText("You, processing", { exact: true }),
        });
        if (enabled) {
          await expect(processing.getByText(raw, { exact: true })).toBeVisible();
          await expect(processing).toHaveAttribute("aria-busy", "true");
          await expect(page.getByRole("list", { name: "Queued prompts" })).toHaveCount(0);
          await expect.poll(() => calls.length).toBe(1);
          expect(calls[0]).toContain(raw);
          expect(server.assistantRequests).toHaveLength(0);
          if (kind === "mixed") await capture("raw-pending");
          reply.resolve(succeeds ? `<text>${rewritten}</text>` : "No tags");
        }
        await expect.poll(() => server.assistantRequests.length).toBe(1);
        const delivered = succeeds ? rewritten : raw;
        expect(server.assistantRequests[0]).toContain(delivered);
        await expect(page.getByText("Received.", { exact: true })).toBeVisible();
        await expect(messages.getByText(delivered, { exact: true })).toHaveCount(1);
        if (succeeds) await expect(messages.getByText(raw, { exact: true })).toHaveCount(0);
        await expect(processing).toHaveCount(0);
        await expect(composer).toHaveValue("");
        expect(calls).toHaveLength(enabled ? 1 : 0);
        expect(server.assistantRequests).toHaveLength(1);
        if (kind === "mixed") await capture("delivered");
      } finally {
        await app.close();
      }
    } finally {
      reply.resolve("No tags");
      await server.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
