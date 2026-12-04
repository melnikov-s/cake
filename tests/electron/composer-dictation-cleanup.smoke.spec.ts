import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { dictationFixture } from "./fixtures/dictation";
import { fixtureTextReply, startFixtureModelServer } from "./fixtures/fixture-model";
import { openSession } from "./fixtures/workspace-navigation";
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

for (const method of ["Enter", "Send"]) {
  test(`${method} finalizes short speech, then sends once after utility cleanup`, async () => {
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
        await composer.click();
        await expect(page.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
        await configure({
          ready: true,
          speech: true,
          text: "Um, use JSON",
          finalText: "Um, use JSON and keep backups.",
        });
        await expect(composer).toHaveValue("Um, use JSON");
        await composer.dispatchEvent("keydown", { key: "Enter", isComposing: true });
        expect(calls).toEqual([]);
        if (method === "Enter") {
          await composer.press("Enter");
          await composer.press("Enter");
        } else await page.getByRole("button", { name: "Send", exact: true }).click();
        await expect.poll(() => calls.length).toBe(1);
        expect(calls[0]).toContain("Um, use JSON and keep backups.");
        await expect(composer).toHaveValue("Um, use JSON and keep backups.");
        expect(server.assistantRequests).toHaveLength(0);
        // Malformed provider output must not prevent Send or retry behind the scenes.
        reply.resolve(
          method === "Enter" ? cleanReply("Export JSON; keep backups.") : "invalid JSON",
        );
        await expect.poll(() => server.assistantRequests.length).toBe(1);
        expect(server.assistantRequests[0]).toContain(
          method === "Enter" ? "Export JSON; keep backups." : "Um, use JSON and keep backups.",
        );
        await expect(composer).toHaveValue("");
        expect(calls).toHaveLength(1);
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
      expect(calls).toHaveLength(2);
      expect(calls[1]).toContain(raw);
      expect(calls[1]).not.toContain("Send it.");
      expect(server.assistantRequests[0]).toContain(cleaned);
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
