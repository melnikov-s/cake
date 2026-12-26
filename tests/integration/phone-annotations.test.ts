import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  chromium,
  devices,
  expect as browserExpect,
  webkit,
  type Locator,
  type Page,
} from "@playwright/test";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import {
  homeScreenInsets,
  homeScreenViewport,
  simulateHomeScreen,
} from "../../scripts/visual-capture/home-screen";
import { ArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { openNetworkListener } from "../../src/server/NetworkListener";
import { ArtifactStorage } from "../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../src/services/storage/ArtifactStorageLive";
import { browserBackendAdapter, browserTestModel } from "./fixtures/browser-backend";
import { openBrowserSession } from "./fixtures/browser-navigation";
import { makeNetworkTestBackend } from "./fixtures/network-backend";
import { remoteBrowser } from "./fixtures/remote-browser";

// Playwright's WebKit is the closest engine to iOS Safari, but it runs on the desktop: it draws
// no selection menu, handles or keyboard. These tests cover Cake's side only.
const engine = existsSync(webkit.executablePath()) ? "webkit" : "chromium";
const shots = ".visual-captures/phone-annotations";
const keyboardHeight = 336;
const iPhone = { width: 393, height: 852 };

const bar = (page: Page) => page.getByRole("group", { name: "Text selection" });
const comment = (page: Page) => page.getByRole("textbox", { name: "Annotation comment" });
const marker = (page: Page) => page.getByRole("button", { name: "View annotation 1" });

const box = async (locator: Locator) => {
  const bounds = await locator.boundingBox();
  assert.ok(bounds);
  return { ...bounds, bottom: bounds.y + bounds.height };
};

/** A Project Session with several long answers, open on a phone. */
const onPhone =
  (use: (page: Page) => Promise<void>, options: { touch?: boolean; homeScreen?: boolean } = {}) =>
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const controlled = browserBackendAdapter(
          "/project",
          true,
          Array.from({ length: 8 }, (_, index) => ({
            id: `answer-${index}`,
            kind: "text" as const,
            role: "assistant" as const,
            status: "complete" as const,
            text: [
              `Answer ${index} opens with this sentence.`,
              ...Array.from(
                { length: index === 4 ? 14 : 5 },
                (_, line) =>
                  `Paragraph ${line} of answer ${index} explains one more part of the plan in enough words to wrap.`,
              ),
            ].join("\n\n"),
          })),
        );
        const root = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "cake-phone-annotations-"))),
          (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
        );
        const backend = yield* makeNetworkTestBackend({
          artifacts: makeArtifactStorageLive(root).pipe(
            Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
          ),
          adapter: controlled.adapter,
          models: [browserTestModel],
        });
        const lineageId = ArtifactLineageId.make("release-plan");
        const markdown = Array.from(
          { length: 14 },
          (_, line) =>
            `Step ${line} of the release plan says in enough words to wrap what is next.`,
        ).join("\n\n");
        yield* Effect.flatMap(ArtifactStorage, (storage) =>
          storage.publishWithLink(
            {
              lineageId,
              expectedLatestRevision: 0,
              workingDirectory: "/project",
              snapshot: {
                protocol: "cake.artifact/v1",
                id: lineageId,
                sessionId: controlled.existingId,
                revision: 1,
                kind: "markdown",
                title: "Release plan",
                payload: { markdown },
                fallback: { markdown },
              },
            },
            {
              lineageId,
              target: { type: "session", sessionId: controlled.existingId },
              selection: { mode: "follow-latest" },
              createdAt: new Date(0).toISOString(),
            },
          ),
        ).pipe(Effect.provideContext(backend.context));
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
          const browser =
            engine === "webkit"
              ? await webkit.launch()
              : await chromium.launch({ channel: "chromium-headless-shell" });
          try {
            const context = await browser.newContext(
              options.touch === false
                ? { viewport: { width: 1200, height: 800 } }
                : devices["iPhone 15"],
            );
            const page = await context.newPage();
            page.setDefaultTimeout(10_000);
            if (options.homeScreen) {
              await page.setViewportSize(homeScreenViewport(iPhone));
              await simulateHomeScreen(page, iPhone);
            }
            // The iOS keyboard shrinks the visual viewport and leaves the window's height alone.
            await page.addInitScript(() => {
              const viewport = window.visualViewport!;
              const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height")!;
              let covered = 0;
              Object.defineProperty(viewport, "height", {
                get: () => height.get!.call(viewport) - covered,
              });
              window.addEventListener("test-keyboard", (event) => {
                covered = (event as CustomEvent<number>).detail;
                viewport.dispatchEvent(new Event("resize"));
              });
            });
            await page.goto(url);
            await openBrowserSession(page, controlled.existingId, {
              tap: options.touch !== false,
            });
            await use(page).catch(async (error: unknown) => {
              await page.screenshot({ path: `${shots}/failure.png` }).catch(() => undefined);
              throw error;
            });
          } finally {
            await browser.close();
          }
        });
      }).pipe(Effect.scoped),
    );

const keyboard = (page: Page, height: number) =>
  page.evaluate(
    (detail) => window.dispatchEvent(new CustomEvent("test-keyboard", { detail })),
    height,
  );

/** Selects `text` in the page. With `press`, a finger starts it, as a long press does on iOS. */
async function select(page: Page, text: string, press?: "touch") {
  await page.evaluate(
    async ({ text, press }) => {
      for (const content of document.querySelectorAll(
        '[data-slot="message-content"], [data-artifact-id]',
      )) {
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const start = node.textContent!.indexOf(text);
          if (start < 0) continue;
          const pointer = (type: string) =>
            node!.parentElement!.dispatchEvent(
              new PointerEvent(type, { pointerType: press, bubbles: true, cancelable: true }),
            );
          if (press) pointer("pointerdown");
          getSelection()!.setBaseAndExtent(node, start, node, start + text.length);
          if (press) pointer("pointercancel");
          await new Promise((done) => setTimeout(done, 50));
          return;
        }
      }
      throw new Error(`No text: ${text}`);
    },
    { text, press },
  );
}

/** Where the selected text is in the window. */
const selected = (page: Page) =>
  page.evaluate(() => {
    const { top, bottom } = getSelection()!.getRangeAt(0).getBoundingClientRect();
    return { top, bottom };
  });

/** The room between the end of the selected text and Cake's actions. */
const distanceBelow = async (page: Page) =>
  Math.round((await box(bar(page))).y - (await selected(page)).bottom);

/** Scrolls until `text` starts `top` pixels under the window's top. */
async function moveTo(page: Page, text: string, top: number) {
  await page.getByText(text).scrollIntoViewIfNeeded();
  await browserExpect
    .poll(async () => {
      const off = (await box(page.getByText(text))).y - top;
      await scroll(page, off);
      return Math.abs(off);
    })
    .toBeLessThan(1);
}

/** Selects everything in the last element that matches, by touch. */
const selectAcross = (page: Page, selector: string) =>
  page
    .locator(selector)
    .last()
    .evaluate((content) => {
      content.dispatchEvent(
        new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true, cancelable: true }),
      );
      getSelection()!.selectAllChildren(content);
    });

const scroll = (page: Page, by: number) =>
  page.evaluate((by) => {
    document.querySelector('[data-slot="workspace"] .transcript')!.scrollTop += by;
  }, by);

/** The text Cake marks as annotated or being annotated. */
const marked = (page: Page) =>
  page.evaluate(() => {
    // SAFETY: a CSS Highlight is a set of the ranges it paints.
    const highlight = CSS.highlights.get("cake-message-comment") as Set<Range> | undefined;
    return [...(highlight ?? [])].map((range) => {
      const { top, bottom } = range.getBoundingClientRect();
      return { text: range.toString(), top, bottom };
    });
  });

/** The field that has focus when the next click has been handled. */
const watchFocus = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string | null>((done) =>
        document
          .querySelector("#root")!
          .ownerDocument.body.addEventListener(
            "click",
            () => done(document.activeElement!.getAttribute("aria-label")),
            { once: true },
          ),
      ),
  );

const fontSize = (field: Locator) =>
  field.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));

async function expectTappable(button: Locator) {
  const { width, height } = await box(button);
  const name = await button.getAttribute("aria-label");
  expect([name, width >= 44, height >= 44]).toEqual([name, true, true]);
}

/** A scroll by finger: iOS takes the touch over once it moves. */
const swipe = (locator: Locator) =>
  locator.evaluate((element) => {
    for (const type of ["pointerdown", "pointermove", "pointercancel"])
      element.dispatchEvent(
        new PointerEvent(type, { pointerType: "touch", bubbles: true, cancelable: true }),
      );
  });

/** Once fades have ended. */
async function shoot(page: Page, name: string) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

/** Draws a stand-in where iOS would show its keyboard. */
async function screenshotWithKeyboard(page: Page, name: string) {
  await page.evaluate((height) => {
    const stand = document.createElement("div");
    stand.id = "test-keyboard";
    stand.textContent = "Keyboard";
    stand.style.cssText = `position:fixed;inset:auto 0 0;height:${height}px;background:#999;display:grid;place-items:center;z-index:999`;
    document.body.append(stand);
  }, keyboardHeight);
  await shoot(page, name);
  await page.evaluate(() => document.querySelector("#test-keyboard")!.remove());
}

describe(`Annotating text on a phone (${engine})`, () => {
  beforeAll(() => mkdir(shots, { recursive: true }));

  it(
    "keeps the actions just below the iOS menu's place while the selection changes and scrolls",
    onPhone(async (page) => {
      const text = "Paragraph 2 of answer 7";
      await moveTo(page, text, 350);
      await select(page, text, "touch");
      await browserExpect(bar(page)).toBeVisible();
      for (const button of await bar(page).getByRole("button").all()) await expectTappable(button);
      // iOS puts its menu above the text, and a handle under its end.
      expect(await distanceBelow(page)).toBe(24);
      await shoot(page, "selected-middle");
      // Dragging a handle on iOS sends only selectionchange.
      await select(page, `${text} explains one more part of the plan in enough words`);
      await browserExpect.poll(() => distanceBelow(page)).toBe(24);
      const before = await box(bar(page));
      await scroll(page, 40);
      await browserExpect.poll(async () => (await box(bar(page))).y).toBeCloseTo(before.y - 40, 0);
    }),
    60_000,
  );

  it(
    "leaves room for the iOS menu near the edges of the screen and around long text",
    onPhone(async (page) => {
      const text = "Paragraph 2 of answer 4";
      // The first line under the conversation's title still has room for the menu above it.
      await moveTo(page, text, 118);
      await select(page, text, "touch");
      await browserExpect.poll(() => distanceBelow(page)).toBe(24);
      await shoot(page, "selected-top");
      // Without that room the menu goes below the text, and the actions below the menu.
      await moveTo(page, text, 50);
      await browserExpect.poll(() => distanceBelow(page)).toBe(24 + 64);

      // No room between the text and the composer: the actions go above the menu.
      const height = page.viewportSize()!.height;
      const composer = page.locator('[data-slot="composer-stack"]');
      const composerTop = (await box(composer)).y;
      await moveTo(page, text, composerTop - 50);
      await select(page, text, "touch");
      const above = async () => (await selected(page)).top - (await box(bar(page))).bottom;
      await browserExpect.poll(above).toBeGreaterThanOrEqual(50);
      await browserExpect.poll(above).toBeLessThan(90);
      await shoot(page, "selected-bottom");

      // The keyboard takes that room too.
      await moveTo(page, text, height - keyboardHeight - 60);
      await select(page, text, "touch");
      await browserExpect.poll(() => distanceBelow(page)).toBe(24);
      await keyboard(page, keyboardHeight);
      await browserExpect
        .poll(async () => (await box(bar(page))).bottom)
        .toBeLessThanOrEqual(height - keyboardHeight);
      await keyboard(page, 0);

      // Longer than the screen: above the composer, where a near miss would press Send.
      await selectAcross(page, '[data-part-id="answer-4"] [data-slot="message-content"]');
      const { top, bottom } = await selected(page);
      expect(bottom - top).toBeGreaterThan(height);
      await moveTo(page, "Paragraph 1 of answer 4", 20);
      await scroll(page, 60);
      await browserExpect
        .poll(async () => (await box(bar(page))).bottom)
        .toBeCloseTo(composerTop - 8, 0);
      await shoot(page, "selected-long");
      // The same while the start is in view and only the end is behind the composer.
      await moveTo(page, "Answer 4 opens with this sentence.", composerTop - 200);
      await browserExpect
        .poll(async () => (await box(bar(page))).bottom)
        .toBeCloseTo(composerTop - 8, 0);
      await bar(page).getByRole("button", { name: "Add annotation" }).tap();
      await browserExpect(comment(page)).toBeFocused();
    }),
    60_000,
  );

  it(
    "writes, edits and removes an annotation with the keyboard open",
    onPhone(async (page) => {
      for (const theme of ["light", "dark"] as const) {
        await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
        await select(page, "Paragraph 3 of answer 7", "touch");
        await browserExpect(bar(page)).toBeVisible();
        await shoot(page, `selected-${theme}`);
        // The latest selection counts, not the one the bar appeared for.
        await select(page, "Paragraph 3 of answer 7 explains");
        const focused = watchFocus(page);
        await bar(page).getByRole("button", { name: "Add annotation" }).tap();
        // iOS opens the keyboard only for a field focused before the tap has been handled.
        expect(await focused).toBe("Annotation comment");
        expect(await page.evaluate(() => getSelection()!.isCollapsed)).toBe(true);
        await browserExpect(bar(page)).toHaveCount(0);
        await keyboard(page, keyboardHeight);
        await comment(page).fill("Say which part.");
        const dialog = page.getByRole("dialog", { name: "Add annotation" });
        const open = page.viewportSize()!.height - keyboardHeight;
        await browserExpect.poll(async () => (await box(dialog)).bottom).toBeLessThanOrEqual(open);
        await browserExpect
          .poll(async () => {
            const above = (await box(dialog)).y;
            return (await marked(page)).map(({ text, top, bottom }) => [
              text,
              top > 40 && bottom <= above,
            ]);
          })
          .toEqual([["Paragraph 3 of answer 7 explains", true]]);
        for (const button of await dialog.getByRole("button").all()) await expectTappable(button);
        expect(await fontSize(comment(page))).toBeGreaterThanOrEqual(16);
        await screenshotWithKeyboard(page, `comment-${theme}`);

        await dialog.getByRole("button", { name: "Add annotation" }).tap();
        await browserExpect(dialog).toHaveCount(0);
        // The keyboard closes, so the text just annotated is in view.
        await browserExpect(page.locator("textarea:focus")).toHaveCount(0);
        await keyboard(page, 0);
        await browserExpect(marker(page)).toBeVisible();
        await shoot(page, `finished-${theme}`);

        await expectTappable(marker(page));
        await marker(page).tap();
        const details = page.getByRole("dialog", { name: "Annotation details" });
        await browserExpect(details).toContainText("Say which part.");
        for (const button of await details.getByRole("button").all()) await expectTappable(button);
        await shoot(page, `details-${theme}`);
        const refocused = watchFocus(page);
        await details.getByRole("button", { name: "Edit annotation" }).tap();
        expect(await refocused).toBe("Edit annotation comment");
        await keyboard(page, keyboardHeight);
        const field = page.getByRole("textbox", { name: "Edit annotation comment" });
        await field.fill("Say which part and why.");
        expect(await fontSize(field)).toBeGreaterThanOrEqual(16);
        await browserExpect.poll(async () => (await box(details)).bottom).toBeLessThanOrEqual(open);
        for (const button of await details.getByRole("button").all()) await expectTappable(button);
        await screenshotWithKeyboard(page, `editing-${theme}`);
        await details.getByRole("button", { name: "Save annotation" }).tap();
        await browserExpect(details).toContainText("Say which part and why.");
        await keyboard(page, 0);
        await details.getByRole("button", { name: "Delete annotation" }).tap();
        await browserExpect(marker(page)).toHaveCount(0);
        expect(await marked(page)).toEqual([]);
      }
    }),
    60_000,
  );

  it(
    "keeps a comment while the page scrolls and asks before a tap discards it",
    onPhone(async (page) => {
      const start = async () => {
        await select(page, "Paragraph 2 of answer 7", "touch");
        await bar(page).getByRole("button", { name: "Add annotation" }).tap();
        await browserExpect(comment(page)).toBeFocused();
      };
      const text = page.getByText("Paragraph 1 of answer 7");
      await start();
      await swipe(text);
      await browserExpect(comment(page)).toBeVisible();
      await comment(page).fill("Keep this.");
      await swipe(text);
      const question = page.getByRole("alertdialog", { name: "Unsubmitted annotation" });
      await browserExpect(question).toHaveCount(0);

      await text.tap();
      await page.waitForTimeout(200);
      await browserExpect(question).toBeVisible();
      await question.getByRole("button", { name: "Keep editing" }).tap();
      await browserExpect(comment(page)).toHaveValue("Keep this.");
      await browserExpect(comment(page)).toBeFocused();
      await page.getByRole("button", { name: "Cancel annotation" }).tap();
      await question.getByRole("button", { name: "Discard" }).tap();
      await browserExpect(comment(page)).toHaveCount(0);
      expect(await marked(page)).toEqual([]);

      // Without a comment there is nothing to ask.
      await start();
      await page.getByRole("button", { name: "Cancel annotation" }).tap();
      await browserExpect(comment(page)).toHaveCount(0);
      await start();
      await text.tap();
      await browserExpect(comment(page)).toHaveCount(0);
      await browserExpect(marker(page)).toHaveCount(0);
    }),
    60_000,
  );

  it(
    "acts on text that the tap itself deselects",
    onPhone(async (page) => {
      await select(page, "Paragraph 2 of answer 7", "touch");
      await page.evaluate(() =>
        window.addEventListener("pointerup", () => getSelection()!.removeAllRanges(), {
          capture: true,
          once: true,
        }),
      );
      await bar(page).getByRole("button", { name: "Add annotation" }).tap();
      await browserExpect(comment(page)).toBeFocused();
      expect((await marked(page)).map(({ text }) => text)).toEqual(["Paragraph 2 of answer 7"]);
      await page.getByRole("button", { name: "Cancel annotation" }).tap();

      // Deselecting without choosing an action puts the bar away.
      await select(page, "Paragraph 2 of answer 7", "touch");
      await browserExpect(bar(page)).toBeVisible();
      await page.evaluate(() => getSelection()!.removeAllRanges());
      await browserExpect(bar(page)).toHaveCount(0);
    }),
    60_000,
  );

  it(
    "stays clear of the home indicator when opened from the Home Screen",
    onPhone(
      async (page) => {
        const { height } = page.viewportSize()!;
        const clear = height - homeScreenInsets(iPhone).bottom;
        await page.getByRole("button", { name: "1 artifact" }).tap();
        await page.getByRole("button", { name: /Release plan/ }).tap();
        await browserExpect(page.getByText("Step 0 of the release plan")).toBeVisible();
        // Nothing is docked under an artifact, so its lowest place is the screen's.
        await selectAcross(page, "[data-artifact-id] > div");
        await browserExpect.poll(async () => (await box(bar(page))).bottom).toBe(clear - 8);
        await bar(page).getByRole("button", { name: "Add annotation" }).tap();
        const dialog = page.getByRole("dialog", { name: "Add annotation" });
        await browserExpect.poll(async () => (await box(dialog)).bottom).toBe(clear - 8);
        // The keyboard covers the indicator, so nothing is left free for it.
        await keyboard(page, keyboardHeight);
        await browserExpect
          .poll(async () => (await box(dialog)).bottom)
          .toBe(height - keyboardHeight - 8);
      },
      { homeScreen: true },
    ),
    60_000,
  );

  it(
    "annotates an artifact",
    onPhone(async (page) => {
      await page.getByRole("button", { name: "1 artifact" }).tap();
      await page.getByRole("button", { name: /Release plan/ }).tap();
      await browserExpect(page.getByText("Step 6 of the release plan")).toBeVisible();
      await select(page, "Step 6 of the release plan", "touch");
      await browserExpect.poll(() => distanceBelow(page)).toBe(24);
      await shoot(page, "artifact-selected");
      await bar(page).getByRole("button", { name: "Add annotation" }).tap();
      await browserExpect(comment(page)).toBeFocused();
      await keyboard(page, keyboardHeight);
      await comment(page).fill("Which release?");
      const dialog = page.getByRole("dialog", { name: "Add annotation" });
      await browserExpect
        .poll(async () => {
          const above = (await box(dialog)).y;
          return (await marked(page)).map(({ text, bottom }) => [text, bottom <= above]);
        })
        .toEqual([["Step 6 of the release plan", true]]);
      await screenshotWithKeyboard(page, "artifact-comment");
      await dialog.getByRole("button", { name: "Add annotation" }).tap();
      await keyboard(page, 0);
      const annotations = page.getByRole("button", { name: "View 1 annotation" });
      await annotations.tap();
      await browserExpect(page.getByText("Which release?")).toBeVisible();
      const remove = page.getByRole("button", { name: "Remove annotation 1" });
      await expectTappable(remove);
      await remove.tap();
      await browserExpect(annotations).toHaveCount(0);
    }),
    60_000,
  );

  it(
    "starts a chat about text selected by touch",
    onPhone(async (page) => {
      await select(page, "Paragraph 2 of answer 7", "touch");
      await bar(page).getByRole("button", { name: "Chat about this" }).tap();
      await browserExpect(bar(page)).toHaveCount(0);
      await browserExpect(page.getByText("Side chat", { exact: true }).first()).toBeVisible();
    }),
    60_000,
  );

  it(
    "keeps the actions above everything docked in a side chat",
    () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const cake = yield* remoteBrowser({ engine });
          yield* Effect.promise(async () => {
            const page = await cake.open(devices["iPhone 15"]);
            await page
              .locator('[data-slot="composer-dock"] textarea')
              .first()
              .fill("Question first");
            await page.getByRole("button", { name: "Send", exact: true }).click();
            await browserExpect(page.getByText("Done first.")).toBeVisible();
            await select(page, "Done first", "touch");
            await bar(page).getByRole("button", { name: "Chat about this" }).tap();
            const draft = page.getByRole("complementary", { name: "Side chat" });
            await draft.getByLabel("Message about selected text").fill("Question long4");
            await draft.getByRole("button", { name: "Send", exact: true }).click();
            // The panel takes its chat's title once there is an answer.
            const merge = page.getByRole("button", { name: "Merge into main chat" });
            const side = page.getByRole("complementary").filter({ has: merge });
            const answer = side
              .locator('[data-slot="message-content"]')
              .filter({ hasText: "Done long4." });
            await browserExpect(answer).toBeVisible({ timeout: 20_000 });
            await browserExpect(side.getByRole("button", { name: "Stop" })).toHaveCount(0);
            await browserExpect
              .poll(async () => {
                await answer.evaluate((content) => {
                  content.dispatchEvent(
                    new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }),
                  );
                  getSelection()!.selectAllChildren(content);
                });
                return bar(page).count();
              })
              .toBe(1);
            // The end is in view here, so also try it scrolled behind what is docked.
            for (const by of [0, -200]) {
              await answer.evaluate((content, by) => {
                content.closest("[data-transcript-selection-owner]")!.scrollTop += by;
              }, by);
              await browserExpect
                .poll(async () => (await box(merge)).y - (await box(bar(page))).bottom)
                .toBeGreaterThanOrEqual(8);
              expect((await box(bar(page))).y).toBeGreaterThan(0);
            }
            await shoot(page, "side-chat-selected");
          });
        }).pipe(Effect.scoped),
      ),
    90_000,
  );

  it(
    "shows the actions beside the selection for a mouse and clear of the menu for a finger",
    onPhone(
      async (page) => {
        await select(page, "Paragraph 4 of answer 6");
        await browserExpect(bar(page)).toBeVisible();
        expect((await box(bar(page))).y - (await selected(page)).bottom).toBeLessThan(12);
        await scroll(page, -30);
        await browserExpect(bar(page)).toHaveCount(0);

        await select(page, "Paragraph 4 of answer 6", "touch");
        await browserExpect(bar(page)).toBeVisible();
        // The composer has focus on a wide screen, and WebKit may then put its menu below.
        expect(await distanceBelow(page)).toBe(24 + 64);
        for (const button of await bar(page).getByRole("button").all())
          await expectTappable(button);
      },
      { touch: false },
    ),
    60_000,
  );
});
