import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { glob, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { devices, expect as playwrightExpect, webkit, type Page } from "@playwright/test";
import { Effect } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { discussionHandlers } from "../../src/ipc/server/DiscussionHandlers";
import { projectSessionHandlers } from "../../src/ipc/server/ProjectSessionHandlers";
import type { Visit } from "../../src/renderer/persistence/place-memory";
import { openBrowserSession } from "./fixtures/browser-navigation";
import { phoneNetwork } from "./fixtures/phone-network";
import { remoteBrowser } from "./fixtures/remote-browser";

// WebKit on a small machine needs more than the usual five seconds for a chat with 300 answers.
const browserExpect = playwrightExpect.configure({ timeout: 15_000 });
const phone = devices["iPhone 15"];
const engine = existsSync(webkit.executablePath()) ? "webkit" : "chromium";
const shots = ".visual-captures/phone-return";
type Setup = Effect.Success<ReturnType<typeof remoteBrowser>> & {
  readonly network: ReturnType<typeof phoneNetwork>;
  readonly page: Page;
};
const onPhone = (use: (setup: Setup) => Promise<void>) => () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const network = phoneNetwork();
      const cake = yield* remoteBrowser({ network, engine });
      yield* Effect.promise(async () => {
        const page = await cake.open(phone);
        await use({ ...cake, network, page }).catch(async (error: unknown) => {
          await page.screenshot({ path: `${shots}/failure.png` }).catch(() => undefined);
          throw error;
        });
      });
    }).pipe(Effect.scoped),
  );
const workspace = (page: Page) => page.locator('[data-slot="workspace"]');
const startSession = async ({ request, project }: Setup) => {
  const sessionId = randomUUID();
  await request(
    projectSessionHandlers["projectSessions.start"]({
      sessionId,
      workingDirectory: project,
      text: "Question opening",
      attachments: [],
      renderUserMessageAsMarkdown: false,
    }),
  );
  return sessionId;
};

const sessionAnchor = {
  path: "session:test",
  view: "session" as const,
  start: { diffLine: 0 },
  end: { diffLine: 0 },
  selectedText: "",
  contextBefore: "",
  contextAfter: "",
  diff: "",
};

interface ComposerPlace {
  readonly what: string;
  readonly top: number;
  readonly toPaneBottom: number;
}
/** Notes in every frame what a person sees in the middle of the page, and where the composer is. */
const watch = (page: Page) =>
  page.addInitScript(() => {
    const seen: { at: number; what: string; frames: number }[] = [];
    const sent: [number, string][] = [];
    const got: [number, number][] = [];
    const composers: ComposerPlace[] = [];
    Object.assign(window, { seen, sent, got, composers });
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        Object.assign(window, { socketStarted: performance.now() });
        const send = this.send.bind(this);
        this.send = (data) => {
          const tag = /"tag":"([^"]+)"/.exec(String(data))?.[1];
          if (tag) sent.push([Math.round(performance.now()), tag]);
          send(data);
        };
        this.addEventListener("message", ({ data }) =>
          got.push([Math.round(performance.now()), String(data).length]),
        );
        this.addEventListener("open", () =>
          Object.assign(window, { socketOpen: performance.now() }),
        );
      }
    };
    const visible = (element: Element) =>
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const look = () => {
      const any = (selector: string) => [...document.querySelectorAll(selector)].some(visible);
      const what = any('.transcript [data-slot="message"]')
        ? "messages"
        : any('[data-slot="loading-state"], [data-slot="page-loading"] p')
          ? "loading"
          : document.querySelector("#root main")
            ? "blank chat"
            : "blank page";
      const last = seen.at(-1);
      if (last?.what === what) last.frames++;
      else seen.push({ at: Math.round(performance.now()), what, frames: 1 });
      const input = document.querySelector('[data-slot="composer-dock"] textarea');
      const pane = input?.closest('[data-slot="session-pane"]');
      if (input && pane && visible(input)) {
        const place = {
          what,
          top: Math.round(input.getBoundingClientRect().top),
          toPaneBottom: Math.round(
            pane.getBoundingClientRect().bottom - input.getBoundingClientRect().bottom,
          ),
        };
        if (JSON.stringify(composers.at(-1)) !== JSON.stringify(place)) composers.push(place);
      }
      requestAnimationFrame(look);
    };
    look();
  });
const seenOn = (page: Page) =>
  page.evaluate((): { at: number; what: string; frames: number }[] => Reflect.get(window, "seen"));
const composerPlaces = (page: Page) =>
  page.evaluate((): ComposerPlace[] => Reflect.get(window, "composers"));
const timeline = (page: Page) =>
  page.evaluate(() => ({
    seen: Reflect.get(window, "seen"),
    sent: Reflect.get(window, "sent").map((item: unknown[]) => item.join(" ")),
    got: Reflect.get(window, "got")
      .map((item: unknown[]) => item.join(":"))
      .join(" "),
    socketStarted: Math.round(Reflect.get(window, "socketStarted")),
    socketOpen: Math.round(Reflect.get(window, "socketOpen")),
    paint: performance.getEntriesByType("paint").map((e) => [e.name, Math.round(e.startTime)]),
    files: performance.getEntriesByType("resource").flatMap((e) => {
      const r = e as PerformanceResourceTiming;
      return r.transferSize > 20_000 || r.encodedBodySize > 20_000
        ? [
            [
              r.name.split("/").at(-1),
              Math.round(r.startTime),
              Math.round(r.responseEnd),
              r.encodedBodySize,
              r.transferSize,
            ],
          ]
        : [];
    }),
  }));

/** How long Cake waits before it says that it loads. */
const quietMs = 300;
/**
 * Stops the page's age and the animations of its loading text, which together decide when the text
 * appears. Only `passTime` moves them, so the speed of this machine does not matter. Everything
 * else runs as usual: timers, frames, the connection and other animations.
 */
const stopLoadingTime = (page: Page) =>
  page.addInitScript(() => {
    let now = 0;
    const startedAt = new Map<Animation, number>();
    performance.now = () => now;
    const hold = () => {
      for (const animation of document.getAnimations()) {
        const target = animation.effect instanceof KeyframeEffect && animation.effect.target;
        if (!target || !target.closest('[data-slot="page-loading"], [data-slot="chat-loading"]'))
          continue;
        if (!startedAt.has(animation)) {
          animation.pause();
          startedAt.set(animation, now);
        }
        animation.currentTime = now - startedAt.get(animation)!;
      }
    };
    // Before the frame that would start a new animation. WebKit does not list those of the first
    // paint yet, so also in each frame.
    new MutationObserver(hold).observe(document, { childList: true, subtree: true });
    const holdFrame = () => {
      hold();
      requestAnimationFrame(holdFrame);
    };
    holdFrame();
    Object.assign(window, {
      passTime: (until: number) => {
        hold();
        now = until;
        hold();
      },
    });
  });
/** Returns when the page has shown the new time. */
const passTime = (page: Page, until: number) =>
  page.evaluate(async (time) => {
    Reflect.get(window, "passTime")(time);
    for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
  }, until);
/**
 * Opens a session one millisecond before the loading text is due: first with only the page itself,
 * then with Cake's code. The connection carries nothing until `silentDown` ends.
 */
const openWithoutAnswer = async (setup: Setup) => {
  const sessionId = await startSession(setup);
  const page = await setup.page.context().newPage();
  await stopLoadingTime(page); // before `watch`, which looks at each frame after it
  await watch(page);
  setup.network.conditions.silentDown = true;
  const code = Promise.withResolvers<void>();
  // Hold the app bundle, not the first-paint script that runs before the body is parsed.
  await page.route("**/assets/index-*.js", async (route) => {
    await code.promise;
    await route.continue();
  });
  await page.goto(new URL(`/session/${sessionId}`, setup.origin).href, { waitUntil: "commit" });
  await browserExpect(page.locator('[data-slot="page-loading"]')).toBeAttached();
  await passTime(page, quietMs - 1);
  code.resolve();
  await browserExpect(page.locator('[data-slot="chat-loading"]')).toBeAttached();
  await passTime(page, quietMs - 1);
  expect((await seenOn(page)).map(({ what }) => what)).toEqual(["blank page", "blank chat"]);
  return page;
};

const shot = (page: Page, name: string) => page.screenshot({ path: `${shots}/${name}.png` });
const slow = { downBytesPerSecond: 200_000, upBytesPerSecond: 90_000, delayMs: 75 };
const composer = (page: Page) => page.locator('[data-slot="composer-dock"] textarea').first();
const answer = (page: Page) => page.locator(".transcript").getByText("Done opening.");
const path = (page: Page) => new URL(page.url()).pathname;
const projectChatPath = (projectChatId: string) => `/project-chat/${projectChatId.split(":")[1]}`;
/** What this tab saved to open again. Cake writes it to localStorage at the same time. */
const savedPlace = async (page: Page): Promise<Visit | undefined> => {
  const saved = await page.evaluate(() => sessionStorage.getItem("cake.browser.place.v1"));
  return saved === null ? undefined : JSON.parse(saved).visit;
};
/** Waits until a new tab has opened its place. Until then, a panel or side chat makes no history. */
const arrived = (page: Page, address: string) =>
  browserExpect.poll(async () => (await savedPlace(page))?.address).toBe(address);
/** Playwright turns the browser's cache off while it intercepts requests. */
const withCache = (page: Page) => page.context().unrouteAll();

describe(`Returning to Cake on a phone (${engine})`, () => {
  beforeAll(() => mkdir(shots, { recursive: true }));

  it(
    "keeps unsent text by conversation but not sent or erased drafts across cold starts",
    onPhone(async (setup) => {
      const { page, openAgain, origin } = setup;
      const sessionId = await startSession(setup);
      await composer(page).fill("Keep in Cake Chat");
      await openBrowserSession(page, sessionId);
      await browserExpect(answer(page)).toBeVisible();
      await browserExpect(composer(page)).toHaveValue("");
      await composer(page).fill("Question restart");
      // Read only durable storage before pagehide or any teardown can run.
      const context = page.context();
      const next = await openAgain(page);
      await browserExpect(answer(next)).toBeVisible();
      await browserExpect(composer(next)).toHaveValue("Question restart");
      await shot(next, "cold-draft");
      await next.getByRole("button", { name: "Send", exact: true }).tap();
      await browserExpect(next.getByText(/Done restart\./).last()).toBeVisible();
      await page.close(); // a stale tab closing must not write the old draft back
      await next.close();
      const again = await context.newPage();
      await again.goto(origin);
      await browserExpect(answer(again)).toBeVisible();
      await browserExpect(composer(again)).toHaveValue("");
      await again.goto(new URL("/cake-chat", origin).href);
      await browserExpect(composer(again)).toHaveValue("Keep in Cake Chat");
      await composer(again).fill("");
      const last = await openAgain(again);
      await browserExpect.poll(() => path(last)).toBe("/cake-chat");
      await browserExpect(composer(last)).toHaveValue("");
    }),
    90_000,
  );

  it(
    "opens the same session after a reload, and after everything but the last place is lost",
    onPhone(async (setup) => {
      const { page, openAgain } = setup;
      const sessionId = await startSession(setup);
      await openBrowserSession(page, sessionId);
      await browserExpect(answer(page)).toBeVisible();
      await page.reload();
      await browserExpect(workspace(page)).toHaveAttribute("data-session-id", sessionId);
      await browserExpect(answer(page)).toBeVisible();
      expect(path(page)).toBe(`/session/${sessionId}`);
      // A closed Home Screen app starts at "/" and has no sessionStorage.
      const next = await openAgain(page);
      await browserExpect(workspace(next)).toHaveAttribute("data-session-id", sessionId);
      await browserExpect(answer(next)).toBeVisible();
      expect(path(next)).toBe(`/session/${sessionId}`);
      await shot(next, "phone-restored");
    }),
    90_000,
  );

  it(
    "returns to the message that was being read",
    onPhone(async ({ page, openAgain, projectChatId }) => {
      await page.goto(new URL(projectChatPath(projectChatId), page.url()).href);
      await browserExpect(page.getByText("Earlier answer 299")).toBeVisible();
      const transcript = page.locator(".transcript").first();
      await transcript.evaluate((element) => {
        // The start of a reader's scroll. Without it Cake still follows the end, and returns there
        // when a row is measured late.
        element.dispatchEvent(new WheelEvent("wheel", { deltaY: -1500, bubbles: true }));
        element.scrollTop -= 1500;
      });
      const top = (tab: Page) =>
        tab.evaluate(() => {
          const area = document.querySelector(".transcript")!.getBoundingClientRect();
          const first = [...document.querySelectorAll('.transcript [data-slot="message"]')].find(
            (item) => item.getBoundingClientRect().bottom > area.top + 60,
          );
          return { text: first?.textContent, y: first?.getBoundingClientRect().top ?? NaN };
        });
      // Cake saves the position when it has not changed for a while.
      await browserExpect.poll(async () => (await savedPlace(page))?.reading?.kind).toBe("message");
      const before = await top(page);
      for (const tab of [await openAgain(page), (await page.reload(), page)])
        await browserExpect(async () => {
          const { text, y } = await top(tab);
          expect(text).toBe(before.text);
          expect(Math.abs(y - before.y)).toBeLessThan(8);
        }).toPass({ timeout: 20_000 });
    }),
    90_000,
  );

  it(
    "keeps drafts private when a different account signs in to the same phone",
    onPhone(async ({ page, origin }) => {
      await composer(page).fill("Owner draft");
      const switchAccount = async (name: string) => {
        await page.context().clearCookies();
        await page.goto(origin);
        await page.getByRole("button", { name }).click();
        await browserExpect(composer(page)).toBeVisible();
      };
      await switchAccount("Use another account");
      await browserExpect(composer(page)).toHaveValue("");
      await composer(page).fill("Guest draft");
      await switchAccount("Sign in with Google");
      await browserExpect(composer(page)).toHaveValue("Owner draft");
    }),
    90_000,
  );

  it(
    "returns to the same place after signing in again",
    onPhone(async (setup) => {
      const { page, origin } = setup;
      const sessionId = await startSession(setup);
      await openBrowserSession(page, sessionId);
      await page.context().clearCookies();
      await page.reload();
      expect(new URL(page.url()).pathname).toBe("/auth/login");
      await page.getByRole("button", { name: "Sign in with Google" }).click();
      await browserExpect(workspace(page)).toHaveAttribute("data-session-id", sessionId);
      expect(page.url()).toBe(`${origin}/session/${sessionId}`);
      // Signed out while the page is open and connected: its own button leads to the same address.
      await browserExpect(answer(page)).toBeVisible();
      await page.context().clearCookies();
      setup.network.cut();
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByRole("button", { name: "Sign in with Google" }).click();
      await browserExpect(workspace(page)).toHaveAttribute("data-session-id", sessionId);
      expect(page.url()).toBe(`${origin}/session/${sessionId}`);
    }),
    90_000,
  );

  it(
    "goes back and forward through chats, the panel and settings",
    onPhone(async (setup) => {
      const { page, projectChatId } = setup;
      const sessionId = await startSession(setup);
      await browserExpect(composer(page)).toBeVisible();
      await browserExpect.poll(() => path(page)).toBe("/cake-chat");
      await arrived(page, "/cake-chat");
      const panel = page.getByRole("complementary", { name: "Workspace", exact: true });
      await page.locator('[data-slot="shell-workspace-toggle"]').tap();
      await browserExpect(panel).toBeVisible();
      await page.goBack();
      await browserExpect(panel).toBeHidden();
      await openBrowserSession(page, sessionId);
      await browserExpect.poll(() => path(page)).toBe(`/session/${sessionId}`);
      await page.goto(new URL(projectChatPath(projectChatId), page.url()).href);
      await browserExpect(page.getByText("Earlier answer 299")).toBeVisible();
      await page.goBack();
      await browserExpect(workspace(page)).toHaveAttribute("data-session-id", sessionId);
      await browserExpect(answer(page)).toBeVisible();
      await page.goBack();
      await browserExpect.poll(() => path(page)).toBe("/cake-chat");
      await browserExpect(workspace(page)).not.toHaveAttribute("data-session-id", sessionId);
      await page.goForward();
      await browserExpect(workspace(page)).toHaveAttribute("data-session-id", sessionId);
    }),
    90_000,
  );

  it(
    "opens a side chat again, and goes back to the chat under it",
    onPhone(async (setup) => {
      const { page, project, request, openAgain } = setup;
      const sessionId = await startSession(setup);
      await openBrowserSession(page, sessionId);
      await browserExpect(answer(page)).toBeVisible();
      const { thread } = await request(
        discussionHandlers["discussionSessions.start"]({
          parentSessionId: sessionId,
          workingDirectory: project,
          anchor: { ...sessionAnchor, selectedText: "A quoted passage" },
          text: "Question aside",
          clientId: randomUUID(),
        }),
      );
      const address = `/session/${sessionId}/side-chat/${thread.sidecarSessionId}`;
      await page.goto(new URL(address, page.url()).href);
      const aside = (tab: Page) => tab.locator(".side-chat-panel").getByText("Done aside.");
      await browserExpect(aside(page)).toBeVisible();
      const next = await openAgain(page);
      await browserExpect(aside(next)).toBeVisible();
      expect(path(next)).toBe(address);
      await arrived(next, address);
      await shot(next, "phone-side-chat");
      await next.getByRole("button", { name: "Close side chat" }).tap();
      await browserExpect(answer(next)).toBeVisible();
      await browserExpect.poll(() => path(next)).toBe(`/session/${sessionId}`);
      await next.goBack();
      await browserExpect(aside(next)).toBeVisible();
      expect(path(next)).toBe(address);
      await next.reload();
      await browserExpect(aside(next)).toBeVisible();
    }),
    90_000,
  );

  it(
    "shows the Project Chat and says so when the session is gone or was resolved",
    onPhone(async (setup) => {
      const { page, project, request, stop, openAgain, projectChatId } = setup;
      for (const end of ["resolved", "deleted"] as const) {
        const sessionId = await startSession(setup);
        await page.goto(new URL(`/session/${sessionId}`, page.url()).href);
        await browserExpect(answer(page)).toBeVisible();
        // Only a session that was live when last seen can have been resolved since.
        await browserExpect
          .poll(() => savedPlace(page))
          .toMatchObject({ address: `/session/${sessionId}`, live: true });
        await page.goto("about:blank");
        if (end === "resolved")
          await request(
            projectSessionHandlers["projectSessions.resolve"]({
              sessionId,
              workingDirectory: project,
            }),
          );
        else {
          const start = await stop();
          const files = glob(join(dirname(project), `**/*${sessionId}*`));
          for await (const file of files) await rm(file, { recursive: true, force: true });
          await start();
        }
        const next = await openAgain(page);
        // A restarted Cake knows nobody.
        if (end === "deleted")
          await next.getByRole("button", { name: "Sign in with Google" }).click();
        await browserExpect(
          next.getByText(
            end === "resolved" ? "Session was resolved" : "Session no longer available",
          ),
        ).toBeVisible();
        await browserExpect(next.getByText("Showing its Project Chat.")).toBeVisible();
        await browserExpect(workspace(next)).toHaveAttribute("data-session-id", projectChatId);
        expect(path(next)).toBe(projectChatPath(projectChatId));
        await shot(next, `phone-${end}`);
        await page.goto(next.url());
        await next.close();
      }
    }),
    90_000,
  );

  it(
    "delivers a waiting message once after the return, to the chat that is open again",
    onPhone(async (setup) => {
      const { page, network, model, openAgain, transcript } = setup;
      const sessionId = await startSession(setup);
      await openBrowserSession(page, sessionId);
      await browserExpect(answer(page)).toBeVisible();
      network.conditions.offline = true;
      network.cut();
      await composer(page).fill("Question waiting");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await browserExpect
        .poll(() =>
          page.evaluate(() =>
            Object.entries(localStorage).some(
              ([key, value]) =>
                key.startsWith("cake.browser.message.") && value.includes("Question waiting"),
            ),
          ),
        )
        .toBe(true);
      const next = await openAgain(page);
      await page.close();
      await browserExpect(workspace(next)).toHaveAttribute("data-session-id", sessionId);
      network.conditions.offline = false;
      await browserExpect(next.getByText("Done waiting.")).toBeVisible();
      await browserExpect(composer(next)).toHaveValue("");
      expect(path(next)).toBe(`/session/${sessionId}`);
      expect(
        (await transcript(sessionId)).filter((part) => part.text === "Question waiting"),
      ).toHaveLength(1);
      expect(model.questions.filter((question) => question === "waiting")).toHaveLength(1);
    }),
    90_000,
  );

  it(
    "does not reload a page that is still alive",
    onPhone(async (setup) => {
      const { page, network } = setup;
      const sessionId = await startSession(setup);
      await openBrowserSession(page, sessionId);
      await page.evaluate(() => Object.assign(window, { samePage: true }));
      for (let time = 0; time < 3; time++) {
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            value: "hidden",
            configurable: true,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        network.cut();
        // test-time: measurement — Simulate a brief visit to another app while WebKit loses its socket.
        await page.waitForTimeout(300);
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            value: "visible",
            configurable: true,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await browserExpect.poll(() => network.current() !== undefined).toBe(true);
      }
      expect(await page.evaluate(() => Reflect.get(window, "samePage"))).toBe(true);
      await browserExpect(workspace(page)).toHaveAttribute("data-session-id", sessionId);
      await browserExpect(answer(page)).toBeVisible();
    }),
    90_000,
  );

  it.each([
    { name: "phone", device: phone },
    { name: "iPad", device: devices["iPad Pro 11"] },
    { name: "desktop", device: { viewport: { width: 1280, height: 800 } } },
  ])(
    "says that it is loading from the first paint until the messages at $name width",
    ({ name, device }) =>
      onPhone(async (setup) => {
        const { page: first, network, open } = setup;
        const page = name === "phone" ? first : await open(device);
        const sessionId = await startSession(setup);
        const address = new URL(`/session/${sessionId}`, page.url()).href;
        await page.goto(address);
        await browserExpect(answer(page)).toBeVisible();
        await page.goto("about:blank");
        const next = await page.context().newPage();
        await watch(next);
        // Refused from the start: WebKit takes the first screenshot only once Cake's code has loaded.
        Object.assign(network.conditions, slow, { offline: true });
        const opening = next.goto(address);
        const label = (text: string) => next.getByText(text, { exact: true }).first();
        await browserExpect(label("Loading Cake")).toBeVisible();
        await browserExpect.poll(async () => (await seenOn(next)).at(-1)?.what).toBe("loading");
        await shot(next, `${name}-first-paint`);
        await opening;
        await browserExpect(label("Connecting")).toBeVisible();
        await shot(next, `${name}-connecting`);
        network.conditions.delayMs = 600;
        network.conditions.offline = false;
        await browserExpect(label("Loading messages")).toBeVisible();
        await shot(next, `${name}-loading`);
        await browserExpect(answer(next)).toBeVisible();
        // Playwright can see a mounted row while the list still draws it at zero opacity.
        await browserExpect.poll(async () => (await seenOn(next)).at(-1)?.what).toBe("messages");
        await shot(next, `${name}-restored`);
        // Up to two frames between other states is not something a person sees. Counted in frames,
        // because a busy machine draws each of them for longer.
        const states = (await seenOn(next)).filter(
          ({ frames }, index, all) => index === 0 || index === all.length - 1 || frames > 2,
        );
        expect(states.map(({ what }) => what)).toEqual(["blank page", "loading", "messages"]);
        // The composer comes with the messages, at the bottom of the pane, and stays there.
        const places = await composerPlaces(next);
        expect(places).toEqual([{ ...places[0], what: "messages" }]);
        expect(places[0]!.toPaneBottom).toBeLessThan(100);
        network.conditions.offline = true;
        network.cut();
        await browserExpect(next.getByText("Reconnecting…")).toBeVisible();
        await shot(next, `${name}-reconnecting`);
      })(),
    120_000,
  );

  it(
    "never shows loading text when the messages arrive before it is due",
    onPhone(async (setup) => {
      const page = await openWithoutAnswer(setup);
      // The text becomes due while the messages are already there but still being placed.
      await page.evaluate((time) => {
        const placing = new MutationObserver(() => {
          if (!document.querySelector('.transcript [data-slot="message"]')) return;
          placing.disconnect();
          Object.assign(window, {
            dueWhilePlacing: document.querySelector('[data-slot="chat-loading"]') !== null,
          });
          Reflect.get(window, "passTime")(time);
        });
        placing.observe(document, { childList: true, subtree: true });
      }, quietMs * 2);
      setup.network.conditions.silentDown = false;
      await browserExpect(answer(page)).toBeVisible();
      await browserExpect(page.locator('[data-slot="chat-loading"]')).not.toBeAttached();
      expect(await page.evaluate(() => Reflect.get(window, "dueWhilePlacing"))).toBe(true);
      await passTime(page, quietMs * 10);
      expect((await seenOn(page)).map(({ what }) => what)).toEqual([
        "blank page",
        "blank chat",
        "messages",
      ]);
    }),
    90_000,
  );

  it(
    "shows loading text once it is due, until the messages arrive",
    onPhone(async (setup) => {
      const page = await openWithoutAnswer(setup);
      await passTime(page, quietMs + 1);
      expect((await seenOn(page)).at(-1)?.what).toBe("loading");
      setup.network.conditions.silentDown = false;
      await browserExpect(answer(page)).toBeVisible();
      await browserExpect(page.locator('[data-slot="chat-loading"]')).not.toBeAttached();
      await passTime(page, quietMs * 10);
      expect((await seenOn(page)).map(({ what }) => what)).toEqual([
        "blank page",
        "blank chat",
        "loading",
        "messages",
      ]);
    }),
    90_000,
  );

  it(
    "measures a slow return",
    onPhone(async (setup) => {
      const { page, network } = setup;
      await browserExpect(composer(page)).toBeVisible();
      await composer(page).fill("Question first");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await browserExpect(page.getByText("Done first.").last()).toBeVisible();
      const sessionId = await startSession(setup);
      await withCache(page);
      // Close to what Chrome's DevTools call Fast 3G.
      Object.assign(network.conditions, slow);
      const next = await page.context().newPage();
      await watch(next);
      const results = [];
      for (const [visit, address, text] of [
        ["first", page.url(), "Done first."],
        ["again", page.url(), "Done first."],
        ["session", new URL(`/session/${sessionId}`, page.url()).href, "Done opening."],
      ] as const) {
        const before = network.connections.length;
        await next.goto(address, { waitUntil: "commit" });
        await browserExpect(next.locator(".transcript").getByText(text).last()).toBeVisible({
          timeout: 60_000,
        });
        // test-time: measurement — Include post-render WebKit socket bytes in the three-second transfer sample.
        await next.waitForTimeout(3000);
        results.push({
          visit,
          ...(await timeline(next)),
          socketBytes: network.connections.slice(before).map((item) => item.bytesDown),
        });
      }
      await writeFile(
        `${shots}/timeline-${process.env.LABEL ?? "now"}.json`,
        JSON.stringify(results, null, 1),
      );
    }),
    180_000,
  );
});
