import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, devices, expect as browserExpect, type Page } from "@playwright/test";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { openNetworkListener } from "../../src/server/NetworkListener";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { makeNetworkTestBackend } from "./fixtures/network-backend";
import { rpcFrames } from "./fixtures/rpc-frames";
import {
  browserRail,
  openBrowserSession,
  phoneLayoutProblems,
  showBrowserSessions,
  viewTabs,
} from "./fixtures/browser-navigation";
import { browserBackendAdapter, browserTestModel } from "./fixtures/browser-backend";

/** The conversation fills the phone, stays inside it, and every control is big enough to tap. */
async function expectPhoneChat(page: Page, width: number) {
  const send = page.getByRole("button", { name: "Send", exact: true });
  const composer = page.locator('[data-slot="workspace"] form').filter({ has: send });
  await browserExpect
    .poll(async () => (await composer.boundingBox())?.width ?? 0)
    .toBeGreaterThanOrEqual(width - 24);
  const prose = page.locator('.transcript [data-slot="message-content"]').last();
  const box = await prose.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(width - 40);
  expect(
    await prose
      .locator("p")
      .first()
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize)),
  ).toBeGreaterThanOrEqual(16);
  expect(await phoneLayoutProblems(page)).toEqual([]);
}

it.each([320, 360, 384, 390, 412])(
  "touch browser at %ipx navigates, types and recovers without replay",
  async (width) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const controlled = browserBackendAdapter(
          "/project",
          true,
          Array.from({ length: 24 }, (_, index) => ({
            id: `history-${index}`,
            kind: "text" as const,
            role: "assistant" as const,
            status: "complete" as const,
            text: `Earlier answer ${index}\n\n${"Retained transcript content. ".repeat(20)}`,
          })),
        );
        const backend = yield* makeNetworkTestBackend({
          adapter: controlled.adapter,
          models: [browserTestModel],
        });
        const listener = yield* openNetworkListener(
          { port: 0, browserAssetsDirectory: resolve("out/browser") },
          {
            homeDirectory: "/home/test",
            cakeChat: {
              agentDirectory: "/agent",
              location: cakeChatLocations.make({
                homeDirectory: "/home/test",
                sessionDirectory: "/chat",
              }),
            },
          },
        ).pipe(Effect.provideContext(backend.context));
        assert.equal(listener.address._tag, "InetAddressV4");
        const url = `http://127.0.0.1:${listener.address.port}`;
        yield* Effect.promise(async () => {
          const browser = await chromium.launch({ channel: "chromium-headless-shell" });
          try {
            const context = await browser.newContext({
              ...devices["Pixel 7"],
              viewport: { width, height: 844 },
            });
            const page = await context.newPage();
            page.setDefaultTimeout(15_000);
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message));
            let connections = 0;
            let snapshots = 0;
            let sever: (() => void) | undefined;
            let halfOpen: number | undefined;
            let unavailable = false;
            let probeReplies = 0;
            const frames = rpcFrames();
            const promptIds = new Set<string>();
            let promptReceipts = 0;
            await page.routeWebSocket("**/rpc", (socket) => {
              connections++;
              if (unavailable) {
                socket.close();
                return;
              }
              const { fromPage, fromServer } = frames.connection();
              const server = socket.connectToServer();
              const current = connections;
              sever = () => {
                socket.close();
                server.close();
              };
              socket.onMessage((message) => {
                if (halfOpen === current) return; // Nothing arrives, and neither side learns that.
                for (const { tag, id } of fromPage(message))
                  if (tag === "sessionChats.prompt") promptIds.add(String(id));
                server.send(message);
              });
              server.onMessage((message) => {
                if (halfOpen === current) return;
                for (const { _tag, requestId } of fromServer(message)) {
                  if (_tag === "Pong") probeReplies++;
                  if (_tag === "Exit" && promptIds.delete(String(requestId))) promptReceipts++;
                }
                if (String(message).includes('"streaming"')) snapshots++;
                socket.send(message);
              });
            });
            await page.goto(url);
            // Page entry is global Cake Chat, in the Chat tab.
            const chatTab = viewTabs(page).getByRole("button", { name: /^Chat/ });
            await browserExpect(chatTab).toHaveAttribute("aria-pressed", "true");
            const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
            await browserExpect(workspace).toHaveCount(0);
            // Choosing a session from its tab reveals that conversation.
            await openBrowserSession(page, controlled.existingId, { tap: true });
            await browserExpect(workspace).toHaveCount(0);
            const composer = page.locator('[data-slot="workspace"] textarea').first();
            await browserExpect(composer).toBeVisible();
            // Opening a conversation leaves the keyboard closed until the reader asks for it.
            await browserExpect(composer).not.toBeFocused();
            await expectPhoneChat(page, width);
            await browserExpect(
              page.getByRole("button", { name: "Open settings", exact: true }),
            ).toHaveCount(0);
            await browserExpect(
              page.getByRole("button", { name: "VS Code", exact: true }),
            ).toBeHidden();
            await browserExpect(
              page.getByRole("button", { name: "Terminal", exact: true }),
            ).toBeVisible();
            await showBrowserSessions(page, { tap: true });
            await browserExpect(
              workspace.getByRole("region", { name: /^(?:Project|All) Sessions$/, exact: true }),
            ).toBeVisible();
            const sessionRow = workspace.locator(
              `.session-item[data-session-id="${controlled.existingId}"]`,
            );
            await sessionRow.getByRole("button", { name: /^Actions for / }).tap();
            const sessionActions = page.getByRole("dialog", { name: "Session actions" });
            await browserExpect(
              sessionActions.getByRole("button", { name: "Rename", exact: true }),
            ).toBeVisible();
            await browserExpect(workspace).toBeVisible();
            await page.touchscreen.tap(5, 5);
            await browserExpect(sessionActions).toHaveCount(0);
            await chatTab.tap();
            await browserExpect(workspace).toHaveCount(0);
            const input = page.locator('[data-slot="workspace"] textarea').first();
            const send = page.getByRole("button", { name: "Send", exact: true });
            await input.tap();
            await input.pressSequentially("Draft from my phone");
            await browserExpect(input).toBeFocused();
            await browserExpect(input).toHaveValue("Draft from my phone");
            await browserExpect(send).toBeEnabled();
            expect(await input.evaluate((element) => getComputedStyle(element).fontSize)).toBe(
              "16px",
            );
            // A trackpad's right click. Touch alone has no way to this menu.
            await input.click({ button: "right" });
            await page
              .getByRole("dialog", { name: "Composer", exact: true })
              .getByRole("button", { name: "Insert model reference", exact: true })
              .tap();
            await browserExpect(
              page.getByRole("dialog", { name: "Model reference" }),
            ).toBeVisible();
            await page.keyboard.press("Escape");
            await browserExpect(page.getByRole("dialog")).toHaveCount(0);
            await browserExpect(input).toHaveValue("Draft from my phone");
            await context.grantPermissions(["clipboard-read", "clipboard-write"]);
            const chooseMessageOption = async (name: string) => {
              await input.click({ button: "right" });
              await page
                .getByRole("dialog", { name: "Composer", exact: true })
                .getByRole("button", { name, exact: true })
                .tap();
              await browserExpect(page.getByRole("dialog")).toHaveCount(0);
            };
            await chooseMessageOption("Select all");
            await chooseMessageOption("Cut");
            await browserExpect(input).toHaveValue("");
            await chooseMessageOption("Paste");
            await browserExpect(input).toHaveValue("Draft from my phone");
            const longDraft = Array.from(
              { length: 20 },
              (_, index) => `Line ${index}: a retained multiline mobile draft`,
            ).join("\n");
            await input.fill(longDraft);
            // A shorter viewport models keyboard space, not a real OS keyboard.
            for (const viewport of [
              { width, height: 360 },
              { width: 844, height: 390 },
            ]) {
              await page.setViewportSize(viewport);
              await browserExpect(input).toBeFocused();
              await browserExpect(input).toHaveValue(longDraft);
              await browserExpect(
                page.getByRole("button", { name: "Open settings", exact: true }),
              ).toHaveCount(0);
              await browserExpect(
                page.getByRole("button", { name: "VS Code", exact: true }),
              ).toBeHidden();
              // The keyboard leaves the tabs. Only turning the phone replaces them.
              await browserExpect(viewTabs(page)).toHaveCount(viewport.width === width ? 1 : 0);
              await browserExpect
                .poll(async () => {
                  const box = await send.boundingBox();
                  return box ? box.y + box.height : Infinity;
                })
                .toBeLessThanOrEqual(viewport.height);
              expect(
                await page.evaluate(
                  () => document.documentElement.scrollWidth <= window.innerWidth,
                ),
              ).toBe(true);
            }
            await page.setViewportSize({ width: 1280, height: 900 });
            await browserExpect(
              page.getByRole("button", { name: "VS Code", exact: true }),
            ).toBeVisible();
            await browserExpect(
              page.getByRole("button", { name: "Terminal", exact: true }),
            ).toBeVisible();
            await browserExpect(page.locator('[data-slot="workspace-header"]')).toHaveCSS(
              "height",
              // The conversation identity row sits below the shell's own title bar (9e71574bc).
              "44px",
            );
            await page.setViewportSize({ width, height: 844 });
            // Tree navigation is a composer command, not a dedicated toolbar action.
            await input.fill("/tree");
            await send.tap();
            const tree = page.getByRole("complementary", { name: "Session tree", exact: true });
            await browserExpect(tree).toBeVisible();
            // The phone tree fills the screen with its inset pane, painted as an opaque card (c7c99e7f).
            await browserExpect(tree.locator(":scope > div").first()).toHaveCSS(
              "background-color",
              await page.locator("body").evaluate(() => {
                const probe = document.createElement("div");
                probe.style.backgroundColor = "var(--card)";
                document.body.append(probe);
                const color = getComputedStyle(probe).backgroundColor;
                probe.remove();
                return color;
              }),
            );
            const treeBounds = await tree.boundingBox();
            expect(treeBounds?.x).toBe(0);
            expect(treeBounds?.width).toBe(width);
            // Below the shell's title bar and the conversation header.
            expect(treeBounds?.y).toBe(93);
            expect((treeBounds?.y ?? 0) + (treeBounds?.height ?? 0)).toBeLessThanOrEqual(844);
            await tree.getByRole("button", { name: "Close Session tree" }).tap();
            await input.fill("Draft from my phone");
            await input.focus();
            expect(controlled.stats.turns).toBe(0);
            await page.getByRole("button", { name: "Model configuration", exact: true }).tap();
            const picker = page.getByRole("dialog");
            await browserExpect(picker).toBeVisible();
            const pickerBounds = await picker.boundingBox();
            expect(pickerBounds?.x).toBeGreaterThanOrEqual(0);
            expect((pickerBounds?.x ?? 0) + (pickerBounds?.width ?? 0)).toBeLessThanOrEqual(width);
            await page.keyboard.press("Escape");
            // Synthetic lifecycle signals exercise resume hooks, not actual device lock/suspension.
            await browserExpect.poll(() => snapshots).toBeGreaterThan(0);
            const transcript = page.locator(".transcript").first();
            // Establish a deterministic paused reading position. Native mobile scrolling
            // physics are not under test; transport recovery must retain this DOM/Store.
            await transcript.evaluate((element) => {
              element.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
              element.scrollTo({ top: 200, behavior: "instant" });
              element.dispatchEvent(new Event("scroll"));
              element.dispatchEvent(new Event("scrollend"));
            });
            const resumeSignals = ["bfcache", "foreground", "offline", "online"];
            for (const signal of resumeSignals) {
              const before = connections;
              const beforeReplies = probeReplies;
              await page.evaluate((signal) => {
                if (signal === "bfcache") {
                  window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
                  window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
                } else if (signal === "foreground")
                  document.dispatchEvent(new Event("visibilitychange"));
                else window.dispatchEvent(new Event(signal));
              }, signal);
              await browserExpect.poll(() => probeReplies).toBeGreaterThan(beforeReplies);
              expect(connections).toBe(before); // Healthy resume must not disconnect anything.
              await browserExpect(input).toHaveValue("Draft from my phone");
              await browserExpect(send).toBeEnabled();
            }
            // Repeated real drops automatically restore authoritative snapshots in the
            // same selected pane, retaining the draft and transcript reading position.
            const scrollTop = await transcript.evaluate((element) => element.scrollTop);
            for (let attempt = 0; attempt < 2; attempt++) {
              const before = connections;
              const beforeSnapshots = snapshots;
              sever?.();
              await browserExpect
                .poll(() => connections, { timeout: 15_000 })
                .toBeGreaterThan(before);
              await browserExpect
                .poll(() => snapshots, { timeout: 15_000 })
                .toBeGreaterThan(beforeSnapshots);
              await browserExpect(input).toHaveValue("Draft from my phone");
              await browserExpect(send).toBeEnabled();
              await browserExpect
                .poll(async () =>
                  Math.abs((await transcript.evaluate((element) => element.scrollTop)) - scrollTop),
                )
                .toBeLessThan(2);
              await browserExpect(page.locator('[data-slot="workspace"]')).toHaveAttribute(
                "data-session-id",
                controlled.existingId,
              );
            }
            // A genuinely half-open connection is replaced after a bounded read-only
            // probe, without replaying a send or remounting navigation/drafts.
            halfOpen = connections;
            const beforeHalfOpen = connections;
            const beforeHalfOpenSnapshots = snapshots;
            await page.evaluate(() => {
              document.dispatchEvent(new Event("visibilitychange"));
              window.dispatchEvent(new Event("online"));
              window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
            });
            await browserExpect
              .poll(() => connections, { timeout: 15_000 })
              .toBeGreaterThan(beforeHalfOpen);
            await browserExpect
              .poll(() => snapshots, { timeout: 15_000 })
              .toBeGreaterThan(beforeHalfOpenSnapshots);
            await browserExpect(input).toHaveValue("Draft from my phone");
            await browserExpect(send).toBeEnabled();
            if (width === 390) {
              unavailable = true;
              const beforeFailure = connections;
              sever?.();
              await browserExpect
                .poll(() => connections, { timeout: 15_000 })
                .toBeGreaterThan(beforeFailure + 1);
              await browserExpect(page.getByText("Reconnecting…")).toBeVisible();
              await browserExpect(input).toHaveValue("Draft from my phone");
              // A message sent now would wait for the connection.
              await browserExpect(send).toBeEnabled();
              unavailable = false;
              const beforeRecovery = snapshots;
              await browserExpect
                .poll(() => snapshots, { timeout: 15_000 })
                .toBeGreaterThan(beforeRecovery);
              await browserExpect(send).toBeEnabled();
            }
            expect(controlled.stats.turns).toBe(0);
            await send.tap();
            await browserExpect(input).toHaveValue("");
            await browserExpect.poll(() => controlled.stats.turns).toBe(1);
            // The composer clears on acceptance, before delivery is acknowledged (44102987).
            // Drop the connection only after the receipt, so this models a post-send drop
            // rather than a lost receipt (covered by browser-chat's lost-receipt test).
            await browserExpect.poll(() => promptReceipts).toBe(1);
            const before = connections;
            sever?.();
            await browserExpect
              .poll(() => connections, { timeout: 15_000 })
              .toBeGreaterThan(before);
            controlled.finish(controlled.existingId);
            // A button send preserves the paused reader (transcript-follow rule 1); the
            // reader returns to the end to read the answer.
            await page.getByRole("button", { name: "Scroll to bottom", exact: true }).tap();
            await browserExpect(
              page.getByText("Completed answer 1", { exact: true }),
            ).toBeVisible();
            expect(controlled.stats.turns).toBe(1);
            // Navigation takes no width until the menu button opens it.
            const rail = page.getByRole("navigation", {
              name: "Projects and global utilities",
              includeHidden: true,
            });
            await browserExpect(rail).toBeHidden();
            await browserRail(page, { tap: true });
            // It is visible while it still slides in.
            await browserExpect.poll(async () => (await rail.boundingBox())?.x).toBe(0);
            expect(await phoneLayoutProblems(page)).toEqual([]);
            // A tap beside the drawer closes it.
            await page.touchscreen.tap(width - 10, 400);
            await browserExpect(rail).toBeHidden();
            await (
              await browserRail(page, { tap: true })
            )
              .getByRole("button", { name: "Open Cake Chat", exact: true })
              .tap();
            await browserExpect(rail).toBeHidden();
            await browserExpect(workspace).toHaveCount(0);
            await browserExpect(page.locator('[data-slot="workspace"]')).toHaveAttribute(
              "data-session-id",
              CAKE_CHAT_SESSION_ID,
            );
            await page.getByRole("button", { name: "Browse context", exact: true }).tap();
            await page.setViewportSize({ width, height: 360 });
            const inspector = page.getByRole("dialog");
            await browserExpect(inspector).toBeVisible();
            const inspectorBounds = await inspector.boundingBox();
            expect(inspectorBounds?.x).toBeGreaterThanOrEqual(0);
            expect(inspectorBounds?.y).toBeGreaterThanOrEqual(0);
            expect((inspectorBounds?.y ?? 0) + (inspectorBounds?.height ?? 0)).toBeLessThanOrEqual(
              360,
            );
            await inspector.getByRole("button", { name: "Close context", exact: true }).tap();
            await page.setViewportSize({ width, height: 844 });
            // iOS sends no contextmenu for a long press, so a visible button opens the actions.
            // It neither opens the project nor closes the drawer behind the menu.
            await browserRail(page, { tap: true });
            const projectName = (await rail
              .getByRole("button", { name: /^Open Project Chat for / })
              .getAttribute("aria-label"))!.replace("Open Project Chat for ", "");
            await rail
              .getByRole("button", { name: `Actions for ${projectName}`, exact: true })
              .tap();
            const projectActions = page.getByRole("dialog", { name: "Project actions" });
            await browserExpect(projectActions).toBeVisible();
            await browserExpect(rail).toBeVisible();
            await browserExpect(page.locator('[data-slot="workspace"]')).toHaveAttribute(
              "data-session-id",
              CAKE_CHAT_SESSION_ID,
            );
            await projectActions
              .getByRole("button", { name: "Project Settings…", exact: true })
              .tap();
            await browserExpect(rail).toBeHidden();
            const projectDialog = page.getByRole("dialog");
            const cancel = projectDialog.getByRole("button", { name: "Cancel", exact: true });
            await cancel.scrollIntoViewIfNeeded();
            const cancelBounds = await cancel.boundingBox();
            expect((cancelBounds?.y ?? 0) + (cancelBounds?.height ?? 0)).toBeLessThanOrEqual(844);
            await cancel.tap();
            await (
              await browserRail(page, { tap: true })
            )
              .getByRole("button", { name: "Settings", exact: true })
              .tap();
            await page.getByRole("combobox", { name: "Settings section" }).selectOption("network");
            await browserExpect(
              page.getByRole("heading", { name: "Network & privacy" }),
            ).toBeVisible();
            expect(await phoneLayoutProblems(page)).toEqual([]);
            await browserExpect(
              page
                .getByRole("combobox", { name: "Settings section" })
                .getByRole("option", { name: "VS Code", exact: true }),
            ).toHaveCount(0);
            await page.setViewportSize({ width: 824, height: 384 });
            await browserExpect(
              page.getByRole("combobox", { name: "Settings section" }),
            ).toBeVisible();
            await browserExpect(
              page.getByRole("button", { name: "Terminal", exact: true }),
            ).toBeHidden();
            expect(
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            ).toBe(true);
            expect(errors).toEqual([]);
          } finally {
            await browser.close();
          }
        });
      }).pipe(Effect.scoped),
    );
  },
  60_000,
);

it("uses the phone layout at phone size without touch, and the desktop layout above it", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const controlled = browserBackendAdapter("/project", true, [
        {
          id: "answer",
          kind: "text" as const,
          role: "assistant" as const,
          status: "complete" as const,
          text: `${"Retained transcript content. ".repeat(20)}

| Basket | Requests before | Requests after | Settled before | Settled after |
| --- | --- | --- | --- | --- |
| 40 items | 46 | 4 | 6.2 s | 1.1 s |`,
        },
      ]);
      const backend = yield* makeNetworkTestBackend({
        adapter: controlled.adapter,
        models: [browserTestModel],
      });
      const listener = yield* openNetworkListener(
        { port: 0, browserAssetsDirectory: resolve("out/browser") },
        {
          homeDirectory: "/home/test",
          cakeChat: {
            agentDirectory: "/agent",
            location: cakeChatLocations.make({
              homeDirectory: "/home/test",
              sessionDirectory: "/chat",
            }),
          },
        },
      ).pipe(Effect.provideContext(backend.context));
      assert.equal(listener.address._tag, "InetAddressV4");
      const url = `http://127.0.0.1:${listener.address.port}`;
      yield* Effect.promise(async () => {
        const browser = await chromium.launch({ channel: "chromium-headless-shell" });
        try {
          const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
          page.setDefaultTimeout(15_000);
          await page.goto(url);
          expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(false);
          await openBrowserSession(page, controlled.existingId);
          await expectPhoneChat(page, 390);
          // A wide table scrolls inside itself.
          const table = page.locator('.transcript [data-streamdown="table"]').locator("..");
          expect(
            await table.evaluate((element) => element.scrollWidth - element.clientWidth),
          ).toBeGreaterThan(0);
          // iOS zooms into a focused field below 16px.
          await browserExpect(page.locator('[data-slot="workspace"] textarea').first()).toHaveCSS(
            "font-size",
            "16px",
          );
          const menu = page.getByRole("button", { name: "Open navigation", exact: true });
          await menu.click();
          const rail = page.getByRole("navigation", { name: "Projects and global utilities" });
          await browserExpect(rail).toBeVisible();
          await page.keyboard.press("Escape");
          await browserExpect(rail).toBeHidden();
          await menu.click();
          await rail.getByRole("button", { name: /^Open Project Chat for / }).click();
          // Code and Browser need a desktop, so a phone has no mode switcher.
          await browserExpect(page.locator('[aria-label="Conversation workspace"]')).toBeHidden();

          await page.setViewportSize({ width: 1280, height: 900 });
          await browserExpect(menu).toHaveCount(0);
          await browserExpect(rail).toBeVisible();
          await browserExpect(page.locator('[data-slot="workspace-header"]')).toHaveCSS(
            "height",
            "44px",
          );
        } finally {
          await browser.close();
        }
      });
    }).pipe(Effect.scoped),
  );
}, 60_000);

it("covers the menu button with full-screen views and dialogs on tablets and phones", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const controlled = browserBackendAdapter("/project", true, [
        {
          id: "answer",
          kind: "text" as const,
          role: "assistant" as const,
          status: "complete" as const,
          text: `The new screen:\n\n![Checkout](${resolve("src/renderer/public/icon-512.png")})`,
        },
      ]);
      const backend = yield* makeNetworkTestBackend({
        adapter: controlled.adapter,
        models: [browserTestModel],
      });
      const listener = yield* openNetworkListener(
        { port: 0, browserAssetsDirectory: resolve("out/browser") },
        {
          homeDirectory: "/home/test",
          cakeChat: {
            agentDirectory: "/agent",
            location: cakeChatLocations.make({
              homeDirectory: "/home/test",
              sessionDirectory: "/chat",
            }),
          },
        },
      ).pipe(Effect.provideContext(backend.context));
      assert.equal(listener.address._tag, "InetAddressV4");
      const url = `http://127.0.0.1:${listener.address.port}`;
      yield* Effect.promise(async () => {
        const browser = await chromium.launch({ channel: "chromium-headless-shell" });
        try {
          for (const viewport of [
            { width: 1194, height: 834 },
            { width: 834, height: 1194 },
            { width: 390, height: 844 },
          ]) {
            const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true });
            const page = await context.newPage();
            page.setDefaultTimeout(15_000);
            await page.goto(url);
            await openBrowserSession(page, controlled.existingId, { tap: true });
            const menu = page.locator('[data-slot="shell-navigation-toggle"]');
            const bounds = (await menu.boundingBox())!;
            const center = [bounds.x + bounds.width / 2, bounds.y + bounds.height / 2] as const;
            /** What a finger on the menu button's place reaches. */
            const front = () =>
              page.evaluate(([x, y]) => {
                const element = document.elementFromPoint(x, y);
                if (element?.closest('[data-slot="shell-navigation-toggle"]')) return "menu";
                return element?.closest('[role="dialog"]') ? "dialog" : "other";
              }, center);
            await browserExpect.poll(front).toBe("menu");
            // Anything wider than the screen lets focus scroll the whole app sideways.
            expect(await page.locator("main").evaluate((main) => main.scrollWidth)).toBe(
              viewport.width,
            );

            await page.getByRole("button", { name: "View Checkout enlarged" }).tap();
            const viewer = page.getByRole("dialog", { name: "Checkout", exact: true });
            await browserExpect(viewer).toBeVisible();
            expect(await front()).toBe("dialog");
            await page.touchscreen.tap(...center);
            await browserExpect(menu).toHaveAttribute("aria-expanded", "false");
            await viewer.getByRole("button", { name: "Exit fullscreen Checkout" }).tap();
            await browserExpect(viewer).toHaveCount(0);

            // The button opens the drawer again. Only a tablet's drawer leaves it in reach.
            expect(await front()).toBe("menu");
            await page.touchscreen.tap(...center);
            const rail = page.getByRole("navigation", { name: "Projects and global utilities" });
            await browserExpect(rail).toBeVisible();
            await browserExpect.poll(async () => (await rail.boundingBox())?.x).toBe(0);
            if (viewport.width > 620) {
              await page.touchscreen.tap(...center);
              await browserExpect(rail).toBeHidden();
              await browserRail(page, { tap: true });
            }

            await rail.getByRole("button", { name: "Actions for Test", exact: true }).tap();
            await page
              .getByRole("dialog", { name: "Project actions" })
              .getByRole("button", { name: "Project Settings…", exact: true })
              .tap();
            await browserExpect(rail).toBeHidden();
            const cancel = page.getByRole("dialog").getByRole("button", { name: "Cancel" });
            await browserExpect(cancel).toBeVisible();
            await browserExpect.poll(front).toBe("dialog");
            await cancel.tap();
            await browserExpect.poll(front).toBe("menu");
            await context.close();
          }
        } finally {
          await browser.close();
        }
      });
    }).pipe(Effect.scoped),
  );
}, 60_000);
