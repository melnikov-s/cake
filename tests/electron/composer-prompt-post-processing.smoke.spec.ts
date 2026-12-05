import { rm } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { dictationFixture } from "./fixtures/dictation";
import { fixtureTextReply, startFixtureModelServer } from "./fixtures/fixture-model";
import { openSession, openSettings } from "./fixtures/workspace-navigation";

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
      silentOutput: true,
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
        const raw = kind === "typed" ? "hi" : prefix + "Um use JSON and keep backups.";
        const rewritten = kind === "typed" ? "Hi!" : prefix + "Use JSON and keep backups.";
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
          has: page.getByText("You · processing", { exact: true }),
        });
        if (enabled) {
          await expect(processing.getByText(raw, { exact: true })).toBeVisible();
          await expect(processing).toHaveAttribute("aria-busy", "true");
          await expect.poll(() => calls.length).toBe(1);
          expect(calls[0]).toContain(raw);
          expect(server.assistantRequests).toHaveLength(0);
          if (kind === "mixed") await capture("raw-pending");
          reply.resolve(succeeds ? JSON.stringify({ text: rewritten }) : "invalid JSON");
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
      reply.resolve("invalid JSON");
      await server.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
