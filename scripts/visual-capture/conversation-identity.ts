import { expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { VisualCaptureScenario } from "./scenarios";
import { createSessionHeaderTitleScenario } from "./session-header-title";

/** Real primary chat, composer and settings; no renderer-store injection. */
export function createConversationIdentityScenario(
  base: VisualCaptureScenario,
): VisualCaptureScenario {
  const titles = createSessionHeaderTitleScenario(base);
  return {
    name: "conversation-identity",
    description:
      "Conversation path on the chat's own header row, below a title bar with centered modes",
    states: [
      "project-chat",
      "long-title",
      "short-title",
      "subagent",
      "browser",
      "browser-menu",
      "global-chat",
      "staged",
      "staged-browser",
      "staged-named-browser",
      "resolved",
    ],
    async seed(paths, theme) {
      const cleanup = await titles.seed(paths, theme);
      await writeFile(
        join(paths.cakeHome, "state", "session-families.json"),
        JSON.stringify({
          version: 12,
          data: {
            families: [],
            turns: [],
            spawnedSessions: [],
            sessionPurposes: [
              {
                sessionId: "visual-short-header-title",
                projectPath: paths.project,
                purpose: "delegated",
                createdPurpose: "delegated",
              },
            ],
          },
        }),
      );
      return cleanup;
    },
    async prepare(page, state, application) {
      await titles.prepare(
        page,
        state === "project-chat" || state.startsWith("staged")
          ? "project-chat"
          : state === "short-title" || state === "subagent"
            ? "short-title"
            : "long-title",
        application,
      );
      // Hovering the dynamic rail intentionally overlays the chat header; leave it before hit tests.
      const leaveRail = async () => {
        await page.mouse.move(500, 80);
        await expect
          .poll(async () => (await page.locator('[data-slot="project-rail"]').boundingBox())?.width)
          .toBe(54);
      };
      await leaveRail();
      const identity = page.getByRole("navigation", { name: "Conversation identity" });
      if (state === "subagent") {
        await page.getByRole("link", { name: "Inspect header worker", exact: true }).click();
        await expect(page.locator('[data-slot="focused-secondary-conversation"]')).toBeVisible();
        await expect(identity).toBeVisible();
        await expect(identity.locator('[data-purpose="delegated"]')).toHaveCount(1);
        await expect(identity.locator('[data-purpose="subagent"]')).toHaveCount(1);
        await expect(identity.locator('[aria-current="page"]')).toHaveAttribute(
          "title",
          /^Read-only/,
        );
        await expect(identity.locator('[aria-current="page"]')).toBeVisible();
        await identity.getByRole("button", { name: "Review", exact: true }).click();
        await expect(page.locator('[data-slot="focused-secondary-conversation"]')).toHaveCount(0);
        await expect(identity).toHaveText("visual-capture-project›Review");
        await page.getByRole("link", { name: "Inspect header worker", exact: true }).click();
        await expect(identity.locator('[data-purpose="subagent"]')).toHaveCount(1);
        await page.mouse.move(500, 80);
        return;
      }
      if (state === "short-title")
        await expect(identity.locator('[data-purpose="delegated"]')).toHaveCount(1);
      if (state === "long-title")
        await expect(identity.locator('[data-purpose="user"]')).toHaveCount(1);
      if (state.startsWith("staged")) {
        await page.getByRole("button", { name: "New session", exact: true }).click();
        await page.getByRole("option", { name: /visual-capture-project/ }).click();
        await expect(page.getByRole("combobox", { name: "Message", exact: true })).toBeVisible();
        await expect(identity).toHaveText("visual-capture-project›New chat");
        await expect(
          identity.getByRole("button", { name: "New chat", exact: true }),
        ).toHaveAttribute("aria-current", "page");
        if (state === "staged-named-browser") {
          const message = page.getByRole("combobox", { name: "Message", exact: true });
          await message.fill("/name Release planning");
          await message.press("Enter");
          await expect(identity).toHaveText("visual-capture-project›Release planning");
        }
        if (state !== "staged") {
          const staged = await identity.textContent();
          await page.getByRole("button", { name: "Browser", exact: true }).click();
          await page
            .getByRole("group", { name: "Companion content" })
            .getByRole("button", { name: "Chat", exact: true })
            .click();
          await expect(identity).toHaveText(staged!);
        }
        await page
          .getByRole("combobox", { name: "Message", exact: true })
          .fill("Unsent project draft");
        await expect(identity.getByRole("button", { name: "Cake Chat", exact: true })).toHaveCount(
          0,
        );
        return;
      }
      if (state === "browser-menu") {
        if (!application) throw new Error("The native Browser page requires Electron");
        await page.getByRole("button", { name: "Browser", exact: true }).click();
        await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
        // Without the chat beside it, the menu opens where the native page would cover it.
        await page.getByRole("button", { name: "Side chats", exact: true }).click();
        const menu = page.getByRole("dialog", { name: "Open side chats", exact: true });
        await expect(menu).toBeVisible();
        const nativePage = () =>
          application.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]!
              .contentView.children.filter((view) => view.getVisible())
              .map((view) => view.getBounds())
              .filter((bounds) => bounds.x > 0 && bounds.width > 0),
          );
        const box = (await menu.boundingBox())!;
        const bottom = Math.floor(box.y + box.height);
        await expect.poll(async () => (await nativePage())[0]?.y).toBeGreaterThanOrEqual(bottom);
        console.log("BROWSER_MENU_GEOMETRY", JSON.stringify({ bottom, page: await nativePage() }));
        return;
      }
      if (state === "resolved") {
        await expect(identity).toBeVisible();
        const title = await identity.locator('[aria-current="page"]').getAttribute("data-tooltip");
        await page.getByRole("button", { name: "Search sessions", exact: true }).click();
        await page.getByRole("combobox").last().fill(title!);
        // Search populates the session catalog, but resolution is the normal Sessions action.
        await page.keyboard.press("Escape");
        const openWorkspace = page.getByRole("button", { name: "Open Workspace", exact: true });
        if (await openWorkspace.isVisible()) await openWorkspace.click();
        await page
          .getByRole("complementary", { name: "Workspace", exact: true })
          .getByRole("button", { name: /^(?:Project|All) Sessions/ })
          .click();
        await page.getByRole("button", { name: `Resolve ${title}`, exact: true }).click();
        await expect(
          page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
        ).toBeVisible();
        await expect(identity).toHaveText("visual-capture-project");
        await expect(
          page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Merge & resolve", exact: true }),
        ).toHaveCount(0);
        return;
      }
      if (state === "global-chat") {
        await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
        await expect(identity).toHaveText("Cake Chat");
        await leaveRail();
      } else if (state === "browser") {
        await page.getByRole("button", { name: "Browser", exact: true }).click();
        await expect(
          page.getByRole("complementary", { name: "Current conversation companion" }),
        ).toBeVisible();
        await page
          .getByRole("group", { name: "Companion content" })
          .getByRole("button", { name: "Chat", exact: true })
          .click();
      }
      if (state === "project-chat") await expect(identity).toHaveText("visual-capture-project");
      const title = await identity.textContent();
      const input = page.getByRole("combobox", { name: /^Message(?: Project Chat| Cake Chat)?$/ });
      await input.fill("Keep this draft");
      // Switching to Browser moves the title into the narrower companion.
      // Let its layout measurement update the truncation before reading all bounds.
      if (state === "browser")
        await expect
          .poll(() => identity.evaluate((nav) => nav.scrollWidth - nav.clientWidth))
          .toBeLessThanOrEqual(1);
      const geometry = await identity.evaluate((nav) => {
        const titleBar = document.querySelector('[data-slot="workspace-native-header"]')!;
        const header = nav.closest('[data-slot="chat-header"]')!;
        const rect = (element: Element) => element.getBoundingClientRect();
        const bounds = rect(nav);
        const modes = rect(titleBar.querySelector('[data-slot="workspace-mode"]')!);
        const toggle = rect(document.querySelector('[data-slot="shell-workspace-toggle"]')!);
        const actions = rect(header.querySelector('[data-slot="chat-actions"]')!);
        const drag = rect(document.querySelector('[data-slot="window-controls-drag-region"]')!);
        const labels = Array.from(nav.querySelectorAll("button > span:last-child"));
        return {
          modesCenterDelta: modes.left + modes.width / 2 - innerWidth / 2,
          leftGap: modes.left - drag.right,
          rightGap: toggle.left - modes.right,
          actionsGap: actions.left - bounds.right,
          actionsInside:
            actions.right <= rect(header).right && actions.bottom <= rect(header).bottom,
          belowTitleBar: bounds.top >= rect(titleBar).bottom,
          insideHeader: bounds.top >= rect(header).top && bounds.bottom <= rect(header).bottom,
          truncated: labels.some((label) => label.scrollWidth > label.clientWidth),
          navOverflow: nav.scrollWidth - nav.clientWidth,
        };
      });
      expect(geometry.insideHeader).toBe(true);
      expect(geometry.belowTitleBar).toBe(true);
      expect(Math.abs(geometry.modesCenterDelta), JSON.stringify(geometry)).toBeLessThanOrEqual(1);
      // The gaps keep room to drag the window on both sides of the modes.
      expect(geometry.leftGap).toBeGreaterThanOrEqual(15);
      expect(geometry.rightGap).toBeGreaterThanOrEqual(15);
      expect(geometry.actionsGap, JSON.stringify(geometry)).toBeGreaterThanOrEqual(0);
      expect(geometry.actionsInside).toBe(true);
      expect(geometry.navOverflow).toBeLessThanOrEqual(1);
      if (
        !["long-title", "browser"].includes(state) &&
        (await page.evaluate(() => innerWidth)) >= 1200
      )
        expect(geometry.truncated, JSON.stringify(geometry)).toBe(false);
      for (const button of await identity.getByRole("button").all())
        await button.click({ trial: true });
      await expect(input).toHaveValue("Keep this draft");
      if (state === "long-title" || state === "short-title") {
        const current = await identity
          .locator('[aria-current="page"]')
          .getAttribute("data-tooltip");
        await identity.getByRole("button", { name: "visual-capture-project", exact: true }).click();
        await expect(
          page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
        ).toBeVisible();
        await expect(identity).toHaveText("visual-capture-project");
        await page.getByRole("button", { name: "Search sessions", exact: true }).click();
        await page.keyboard.type(current!);
        await page
          .getByRole("option", { name: new RegExp(current!) })
          .first()
          .click();
        await expect(identity).toHaveText(title!);
        await expect(input).toHaveValue("Keep this draft");
      }
      console.log("CONVERSATION_IDENTITY_GEOMETRY", JSON.stringify({ state, ...geometry }));
      await page.mouse.move(500, 80);
      await expect
        .poll(async () => (await page.locator('[data-slot="project-rail"]').boundingBox())?.width)
        .toBe(54);
    },
    region: (page) => page.locator("body"),
  };
}
