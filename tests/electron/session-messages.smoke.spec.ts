import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { inDisplayOrder } from "./fixtures/transcript-order";
import { withSystemClipboard } from "./clipboard-harness";
import { closeAgentActivity, openAgentActivity } from "./fixtures/agent-activity";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("incoming report owns its source before and after recap/reload", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-incoming-report-recap-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  const scenario = findVisualCaptureScenario("incoming-report-recap")!;
  await scenario.seed(paths, "dark");
  const app = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_HOME: paths.cakeHome,
      CAKE_ELECTRON_USER_DATA: paths.userData,
      PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const page = await app.firstWindow();
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await scenario.prepare(page, "default");
      const card = page.locator('[data-slot="session-message"]');
      await expect(card).toHaveCount(1);
      await expect(page.locator('[data-slot="message-source"]')).toHaveCount(0);
      const disclosure = card.getByRole("button", {
        name: "Side-chat shared to-dos and merge-back memory",
        exact: true,
      });
      await disclosure.click();
      await expect(card.getByRole("heading", { name: "Proposed plan" })).toBeVisible();
      await expect(card.locator('[data-streamdown="code-block-body"]')).toContainText(
        "const merged = false;",
      );
      await expect(card.locator('[data-slot="message-source"]')).toHaveCount(1);
      await expect(
        card.getByRole("link", {
          name: "Open source",
          exact: true,
        }),
      ).toHaveAttribute("href", "cake://session/visual-incoming-report?message=original-result");
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByText("No code has changed. Shall we review the plan?")).toBeVisible();
    }
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

for (const state of ["default", "project", "reference"]) {
  test(`incoming communication is readable and navigable (${state})`, async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-session-messages-"));
    const paths = {
      cakeHome: join(temporaryRoot, "cake-home"),
      project: join(temporaryRoot, "project"),
      userData: join(temporaryRoot, "user-data"),
    };
    const scenario = findVisualCaptureScenario(
      state === "reference" ? "session-message-variants" : "session-messages",
    )!;
    await scenario.seed(paths, state === "default" ? "light" : "dark");
    if (state === "project") {
      const safePath = `--${resolve(paths.project)
        .replace(/^[/\\]/, "")
        .replace(/[/\\:]/g, "-")}--`;
      const file = join(
        paths.cakeHome,
        "pi",
        "sessions",
        safePath,
        "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
      );
      const entry = {
        type: "message",
        id: "missing-source",
        parentId: "incoming-1",
        timestamp: new Date(0).toISOString(),
        message: {
          role: "user",
          timestamp: 12,
          content: encodeCrossSessionMessage("Historical report from a now-unavailable session.", {
            version: 1,
            messageId: "43b09fbc-e8ab-4c05-b037-8dbd6f43e7b7",
            threadId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
            sequence: 2,
            expectsResponse: false,
            sender: {
              sessionId: "missing-session",
              title: "Session missing-session",
              kind: "project-session",
            },
          }),
        },
      };
      await writeFile(file, `${await readFile(file, "utf8")}${JSON.stringify(entry)}\n`);
    }
    const application = await electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: paths.userData,
        CAKE_HOME: paths.cakeHome,
        PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      const page = await application.firstWindow();
      await scenario.prepare(page, state);
      // A Project Session shows what it was sent. In Cake Chat a report is activity, newest first.
      const inActivity = state !== "project";
      const incoming = (inActivity ? await openAgentActivity(page) : page).getByRole("region", {
        name: "Message from another session",
      });
      // Virtualized rows are not in DOM order (fc455223).
      const card = inActivity ? incoming.last() : await inDisplayOrder(incoming, "first");
      const disclosure = card.locator('[data-slot="response-disclosure"]');
      await expect(disclosure).toHaveAttribute("aria-expanded", String(!inActivity));
      if (inActivity) await disclosure.click();
      await expect(card.getByRole("heading", { name: "Completed" })).toBeVisible();
      await expect(card.locator('[data-slot="session-message-card"]')).toHaveCSS(
        "border-width",
        "1px",
      );
      await expect(card.locator('[data-slot="session-message-card"]')).toHaveCSS(
        "border-radius",
        "10px",
      );
      // One title row: the sender's title is not repeated in a second header.
      await expect(card.locator('[data-slot="response-disclosure"]')).toHaveCount(1);
      await expect(card.locator('[data-slot="message-content"]')).toHaveCSS("border-width", "0px");
      await expect(card).not.toContainText("cake-session-message");
      const message = card.locator("..");
      const actions = message.locator('[data-slot="message-actions"]');
      await expect(actions.getByRole("button")).toHaveCount(state === "reference" ? 2 : 1);
      if (state === "reference")
        await expect(
          actions.getByRole("button", { name: "Reply to message", exact: true }),
        ).toBeVisible();
      const copy = actions.getByRole("button", { name: "Copy response", exact: true });
      await copy.focus();
      await expect(copy).toBeFocused();
      await withSystemClipboard(application, async () => {
        await copy.press("Enter");
        await expect(actions.getByRole("button", { name: "Copied response" })).toBeVisible();
        const copied = await application.evaluate(({ clipboard }) => clipboard.readText());
        expect(copied).toContain("Installed the **manual post-mortem skill**");
        expect(copied).not.toContain("cake-session-message");
      });
      if (state === "reference") {
        const reply = incoming.first();
        await expect(reply.locator('[data-slot="message-source"]')).toHaveCount(0);
        await expect(reply).not.toContainText("Referenced Cake messages");
        await expect(reply).not.toContainText("messages.read");
        const replyMessage = reply.locator("..");
        await expect(replyMessage.getByRole("button", { name: "Copy response" })).toHaveCount(0);
        await expect(
          reply.getByRole("button", {
            name: "Add and globally install manual post-mortem skill",
            exact: true,
          }),
        ).toBeVisible();
        const original = reply.getByRole("button", {
          name: "Add and globally install manual post-mortem skill",
          exact: true,
        });
        await original.focus();
        await original.press("Enter");
        await expect(page.getByRole("heading", { name: "Skill installed" })).toBeVisible();
        await withSystemClipboard(application, async () => {
          await reply.getByRole("button", { name: "Copy message", exact: true }).click();
          await expect(
            page.getByRole("button", { name: "Copied message", exact: true }),
          ).toBeVisible();
          expect(await application.evaluate(({ clipboard }) => clipboard.readText())).toContain(
            "## Skill installed",
          );
        });
        await original.focus();
        await original.press("Enter");
        await expect(original).toHaveAttribute("aria-expanded", "false");
      }
      if (inActivity) await closeAgentActivity(page);
      // Attached reminders now precede the user input and can be above the virtualized window.
      await page.locator(".transcript").hover();
      await page.mouse.wheel(0, -3000);
      const context = page.getByRole("button", { name: "Cake · response mode", exact: true });
      await context.click();
      await expect(page.getByText(/Cake response mode: text/)).toBeVisible();
      await context.click();
      if (state === "project") {
        const fallback = await inDisplayOrder(
          page.getByRole("region", { name: "Message from another session" }),
          "last",
        );
        await expect(
          fallback.getByRole("button", { name: "Source session unavailable", exact: true }),
        ).toBeVisible();
        await expect(fallback).toContainText("Historical report from a now-unavailable session.");
        // Message actions, including Open session, are hidden while their message is offscreen.
        await fallback.scrollIntoViewIfNeeded();
        await fallback.getByRole("link", { name: "Open session", exact: true }).click();
        await expect(
          page.getByText("Cake could not find Project Session missing-session", { exact: true }),
        ).toBeVisible();
        await expect(card).toBeVisible();
      }
      if (inActivity) await openAgentActivity(page);
      await card.scrollIntoViewIfNeeded();
      const source = card.getByRole("link", {
        name: "Open session",
        exact: true,
      });
      await expect(source).toHaveAttribute("href", "cake://session/visual-report-source");
      await source.focus();
      await expect(source).toBeFocused();
      await source.press("Enter");
      await expect(page.locator('[data-slot="chat-header"] [aria-current="page"]')).toHaveText(
        "Add and globally install manual post-mortem skill",
      );
      await expect(page.getByText("Install the skill.", { exact: true })).toBeVisible();
    } finally {
      await application.close();
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });
}
