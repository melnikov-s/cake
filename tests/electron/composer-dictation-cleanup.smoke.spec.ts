import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { dictationFixture } from "./fixtures/dictation";
import { fixtureTextReply, startFixtureModelServer } from "./fixtures/fixture-model";
import { openSession, openSettings } from "./fixtures/workspace-navigation";
import { serializeModelReference } from "../../src/contracts/model-presets/model-reference";
import type { ComposerInputElement } from "../../src/renderer/lib/composer-input-element";

const cleanupPrompt = "Condense rambling into concise requests while preserving every requirement.";
const raw =
  "So for the export I was thinking CSV but actually make that JSON. And the name, let's use report.json. Also can you leave the existing downloads alone? That's important, don't overwrite any of them.";
const cleaned = "Export JSON as report.json without overwriting existing downloads.";
const cleanReply = (text: string) => JSON.stringify({ text });
const modelToken = serializeModelReference({
  provider: "anthropic",
  modelId: "fixture",
  thinkingLevel: "off",
  fastMode: false,
});

for (const references of [false, true]) {
  test(`offers inline cleanup without requesting it (${references ? "reference editor" : "textarea"})`, async () => {
    test.setTimeout(60_000);
    const reply = Promise.withResolvers<string>();
    const calls: string[] = [];
    const server = await startFixtureModelServer({
      dictationCleanup: (body) => {
        calls.push(body);
        return reply.promise;
      },
    });
    const { root, configure, launch } = await dictationFixture({
      dictationEnabled: true,
      providerUrl: server.baseUrl,
      modelReferences: references,
      cleanupPrompt,
      theme: references ? "light" : "dark",
    });
    try {
      await configure({ ready: true, speech: false });
      const application = await launch();
      try {
        const page = await application.firstWindow();
        await openSession(page, "Explain this");
        const composer = page.getByRole("combobox", { name: "Message", exact: true });
        const draft = () => composer.evaluate((element: ComposerInputElement) => element.value);
        const screenshotDir = process.env.CAKE_DICTATION_CLEANUP_SCREENSHOTS;
        const screenshot = async (state: string) => {
          if (!screenshotDir) return;
          await mkdir(screenshotDir, { recursive: true });
          await page.locator('[data-slot="composer-input"]').screenshot({
            path: join(screenshotDir, `${references ? "light" : "dark"}-${state}.png`),
            animations: "disabled",
          });
        };
        await expect(composer).toBeVisible();
        await composer.click();
        await expect(page.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
        const prefix = references ? `${modelToken} Export task: ` : "Export task: ";
        const suffix = "\nTyped postscript.";
        await composer.fill(prefix + suffix);
        await composer.evaluate(
          (element: ComposerInputElement, at) => element.setSelectionRange(at, at),
          prefix.length - 1,
        );
        // Native selection changes must reach React's selection listener.
        await composer.press("ArrowRight");
        await configure({ ready: true, speech: true, text: raw });
        await expect.poll(draft).toBe(prefix + raw + suffix);
        const offer = page.getByRole("button", { name: "Clean up dictation", exact: true });
        await expect(offer).toHaveCount(0);
        await configure({ ready: true, speech: false, text: raw });
        await expect(offer).toBeVisible();
        expect(calls).toEqual([]);
        await expect.poll(draft).toBe(prefix + raw + suffix);
        await screenshot("raw-cleanup-offer");
        const actionPosition = await offer.boundingBox();
        if (references) {
          await offer.focus();
          await expect(offer).toBeFocused();
          await offer.press("Space");
        } else await offer.click();
        const spinner = page.getByRole("status", { name: "Cleaning dictation" });
        await expect(spinner).toBeVisible();
        expect(
          await page.getByRole("button", { name: "Cleaning dictation" }).boundingBox(),
        ).toEqual(actionPosition);
        await expect(composer).toBeFocused();
        await expect.poll(draft).toBe(prefix + raw + suffix);
        await expect.poll(() => calls.length).toBe(1);
        expect(calls[0]).toContain(cleanupPrompt);
        expect(calls[0]).toContain(raw);
        expect(calls[0]).not.toContain("Export task:");
        expect(calls[0]).not.toContain("Typed postscript.");
        await screenshot("cleanup-spinner");
        reply.resolve(cleanReply(cleaned));
        await expect.poll(draft).toBe(prefix + cleaned + suffix);
        await expect(page.locator('[data-slot="dictation-cleanup"]')).toHaveCount(0);
        await screenshot("cleaned-draft");
        await composer.press("ControlOrMeta+z");
        await expect.poll(draft).toBe(prefix + raw + suffix);
        await composer.press("ControlOrMeta+Shift+z");
        await expect.poll(draft).toBe(prefix + cleaned + suffix);
        expect(calls).toHaveLength(1);
      } finally {
        await application.close();
      }
    } finally {
      reply.resolve(cleanReply(cleaned));
      await server.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

for (const [method, eligible] of [
  ["Enter", true],
  ["Send", true],
  ["Enter", false],
] as const) {
  test(`${method} sends once ${eligible ? "after pending cleanup" : "without cleanup below the minimum"}`, async ({}, testInfo) => {
    test.setTimeout(60_000);
    const reply = Promise.withResolvers<string>();
    const calls: string[] = [];
    const server = await startFixtureModelServer({
      assistant: () => fixtureTextReply("Received."),
      dictationCleanup: (body) => {
        calls.push(body);
        return reply.promise;
      },
    });
    const { root, configure, launch } = await dictationFixture({
      dictationEnabled: true,
      providerUrl: server.baseUrl,
      cleanupPrompt,
    });
    try {
      await configure({ ready: true, speech: false });
      const application = await launch();
      try {
        const page = await application.firstWindow();
        await openSession(page, "Explain this");
        const composer = page.getByRole("combobox", { name: "Message", exact: true });
        const interim = "Um, use JSON";
        const final = "Um, use JSON and keep backups.";
        const prefix = "Export request: ";
        const cleanedDraft = `${prefix}Export JSON; keep backups.`;
        const rawDraft = prefix + final;
        if (eligible) {
          await openSettings(page);
          await page.getByRole("button", { name: /Voice & Dictation/ }).click();
          const minimum = page.getByRole("spinbutton", {
            name: "Minimum characters for post-processing",
          });
          await expect(minimum).toHaveValue("280");
          // Only the final (not interim) recognition reaches the configured minimum.
          await minimum.fill(String(final.length));
          await page.getByRole("button", { name: "Back to chat", exact: true }).click();
        }
        await composer.click();
        await expect(composer).toBeFocused();
        await expect(page.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
        await composer.pressSequentially(prefix);
        await configure({ ready: true, speech: true, text: interim, finalText: final });
        await expect(composer).toHaveValue(prefix + interim);
        await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
        await composer.dispatchEvent("keydown", { key: "Enter", isComposing: true });
        expect(calls).toEqual([]);
        if (method === "Enter") {
          await composer.press("Enter");
          await composer.press("Enter");
        } else await page.getByRole("button", { name: "Send", exact: true }).click();
        const messages = page.locator('[data-slot="message"]');
        const processing = messages.filter({
          has: page.getByText("You · processing", { exact: true }),
        });
        const capture = async (name: string) => {
          const path = testInfo.outputPath(`${name}.png`);
          await page.screenshot({ path, animations: "disabled" });
          await testInfo.attach(name, { path, contentType: "image/png" });
        };
        await expect(composer).toHaveValue("");
        const nextDraft = "This is a separate draft.";
        const succeeds = eligible && method === "Enter";
        if (eligible) {
          await expect(processing).toHaveCount(1);
          await expect(processing.getByText(rawDraft, { exact: true })).toBeVisible();
          await expect(processing).toHaveAttribute("aria-busy", "true");
          await expect.poll(() => calls.length).toBe(1);
          expect(calls[0]).toContain(final);
          expect(calls[0]).not.toContain(prefix.trim());
          expect(server.assistantRequests).toHaveLength(0);
          await configure({ ready: true, speech: false });
          await composer.click();
          await composer.pressSequentially(nextDraft);
          await expect(composer).toHaveValue(nextDraft);
          await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
          expect(server.assistantRequests).toHaveLength(0);
          if (succeeds) await capture("pending-dictation");
          // Malformed provider output must not prevent Send or retry behind the scenes.
          reply.resolve(succeeds ? cleanReply("Export JSON; keep backups.") : "invalid JSON");
        }
        await expect.poll(() => server.assistantRequests.length).toBe(1);
        const delivered = succeeds ? cleanedDraft : rawDraft;
        expect(server.assistantRequests[0]).toContain(delivered);
        if (succeeds) expect(server.assistantRequests[0]).not.toContain(rawDraft);
        await expect(page.getByText("Received.", { exact: true })).toBeVisible();
        await expect(messages.getByText(delivered, { exact: true })).toHaveCount(1);
        if (succeeds) await expect(messages.getByText(rawDraft, { exact: true })).toHaveCount(0);
        await expect(processing).toHaveCount(0);
        await expect(composer).toHaveValue(eligible ? nextDraft : "");
        expect(calls).toHaveLength(eligible ? 1 : 0);
        expect(server.assistantRequests).toHaveLength(1);
        if (succeeds) await capture("final-dictation");
      } finally {
        await application.close();
      }
    } finally {
      reply.resolve("invalid JSON");
      await server.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

test("resuming speech cancels manual cleanup; the voice command sends only the dictated draft", async () => {
  test.setTimeout(60_000);
  const obsolete = Promise.withResolvers<string>();
  const calls: string[] = [];
  const server = await startFixtureModelServer({
    assistant: () => fixtureTextReply("Received."),
    dictationCleanup: (body) => {
      calls.push(body);
      return calls.length === 1 ? obsolete.promise : cleanReply(cleaned);
    },
  });
  const { root, configure, launch } = await dictationFixture({
    dictationEnabled: true,
    voiceSend: true,
    providerUrl: server.baseUrl,
    cleanupPrompt,
  });
  try {
    await configure({ ready: true, speech: false });
    const application = await launch();
    try {
      const page = await application.firstWindow();
      await openSession(page, "Explain this");
      const composer = page.getByRole("combobox", { name: "Message", exact: true });
      await composer.click();
      await expect(page.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
      await configure({ ready: true, speech: true, text: raw });
      await expect(composer).toHaveValue(raw);
      await configure({ ready: true, speech: false, text: raw });
      await page.getByRole("button", { name: "Clean up dictation", exact: true }).click();
      await expect.poll(() => calls.length).toBe(1);
      await configure({ ready: true, speech: true, text: "Send it." });
      await expect(composer).toHaveValue(raw + " Send it.");
      await expect(page.locator('[data-slot="dictation-cleanup"]')).toHaveCount(0);
      obsolete.resolve(cleanReply("Obsolete result"));
      await configure({ ready: true, speech: false, text: "Send it." });
      await expect.poll(() => server.assistantRequests.length).toBe(1);
      // The obsolete manual attempt does not override the short-dictation send threshold.
      expect(calls).toHaveLength(1);
      expect(server.assistantRequests[0]).toContain(raw);
      expect(server.assistantRequests[0]).not.toContain("Send it.");
      expect(server.assistantRequests[0]).not.toContain("Obsolete result");
      await expect(composer).toHaveValue("");
    } finally {
      await application.close();
    }
  } finally {
    obsolete.resolve(cleanReply("Obsolete result"));
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("failed manual cleanup can be retried; undo invalidates the in-flight retry", async () => {
  test.setTimeout(60_000);
  const retry = Promise.withResolvers<string>();
  let calls = 0;
  const server = await startFixtureModelServer({
    dictationCleanup: () => (++calls === 1 ? "invalid JSON" : retry.promise),
  });
  const { root, configure, launch } = await dictationFixture({
    dictationEnabled: true,
    providerUrl: server.baseUrl,
    cleanupPrompt,
  });
  try {
    await configure({ ready: true, speech: false });
    const application = await launch();
    try {
      const page = await application.firstWindow();
      await openSession(page, "Explain this");
      const composer = page.getByRole("combobox", { name: "Message", exact: true });
      await composer.click();
      await expect(page.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
      await configure({ ready: true, speech: true, text: raw });
      await expect(composer).toHaveValue(raw);
      await configure({ ready: true, speech: false, text: raw });
      await page.getByRole("button", { name: "Clean up dictation", exact: true }).click();
      await expect(composer).toHaveValue(raw);
      await page.getByRole("button", { name: "Retry dictation cleanup" }).click();
      await expect.poll(() => calls).toBe(2);
      await composer.press("ControlOrMeta+z");
      await expect(composer).toHaveValue("");
      await expect(page.locator('[data-slot="dictation-cleanup"]')).toHaveCount(0);
      retry.resolve(cleanReply(cleaned));
      await composer.press("ControlOrMeta+Shift+z");
      await expect(composer).toHaveValue(raw);
      await composer.press("Shift+Enter");
      await expect(composer).toHaveValue(raw + "\n");
      expect(calls).toBe(2);
    } finally {
      await application.close();
    }
  } finally {
    retry.resolve(cleanReply(cleaned));
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
