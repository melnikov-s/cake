import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { devices, expect as browserExpect, webkit, type Page } from "@playwright/test";
import { Effect, Logger } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { projectSessionHandlers } from "../../src/ipc/server/ProjectSessionHandlers";
import { sessionChatHandlers } from "../../src/ipc/server/SessionChatHandlers";
import { browserRail, openBrowserSession } from "./fixtures/browser-navigation";
import { phoneNetwork } from "./fixtures/phone-network";
import { remoteBrowser } from "./fixtures/remote-browser";

const phone = devices["iPhone 15"];
// Playwright's WebKit is the closest engine to iOS Safari. It is a separate download.
const engine = existsSync(webkit.executablePath()) ? "webkit" : "chromium";
const shots = ".visual-captures/phone-connection";
const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
// test-time: measurement — Pace network fault injection and traffic samples in the real WebKit connection.
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const composerOf = (page: Page) => page.locator('[data-slot="composer-dock"] textarea').first();
const send = async (page: Page, question: string) => {
  await composerOf(page).fill(`Question ${question}`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};
const answered = (page: Page, question: string) =>
  browserExpect(page.getByText(`Done ${question}.`).last()).toBeVisible({ timeout: 30_000 });

type Setup = Effect.Success<ReturnType<typeof remoteBrowser>> & {
  readonly network: ReturnType<typeof phoneNetwork>;
  readonly page: Page;
  /** What Cake wrote to its log. */
  readonly logged: unknown[];
};

/** A phone with a connected Cake Chat that already had one answer. */
const onPhone = (use: (setup: Setup) => Promise<void>) => () => {
  const logged: unknown[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      const network = phoneNetwork();
      const cake = yield* remoteBrowser({ network, engine });
      yield* Effect.promise(async () => {
        const page = await cake.open(phone);
        await browserExpect(composerOf(page)).toBeVisible();
        await send(page, "first");
        await answered(page, "first");
        await use({ ...cake, network, page, logged }).catch(async (error: unknown) => {
          // Shows what the person would have seen. GitHub keeps only the message.
          await page.screenshot({ path: `${shots}/failure.png` }).catch(() => undefined);
          const shown = await page
            .locator("body")
            .innerText()
            .catch(() => "");
          const state = {
            address: page.url(),
            shown: shown.slice(-600),
            asked: cake.model.questions,
          };
          if (error instanceof Error) error.message += `\n${JSON.stringify(state)}`;
          throw error;
        });
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(Logger.layer([Logger.make(({ message }) => void logged.push(message))])),
    ),
  );
};

/** The user's questions in the page, in order, and the same from the server. */
const asked = async ({ page, transcript }: Setup, chat = CAKE_CHAT_SESSION_ID) => {
  const server = (await transcript(chat))
    .filter(({ role, text }) => role === "user" && text.startsWith("Question "))
    .map(({ text }) => text.slice("Question ".length));
  const body = await page.locator('[data-slot="message"]').allInnerTexts();
  const shown = body.flatMap(
    (text) => /^(?:You\n+)?Question (\w+)\s*$/.exec(text.trim())?.[1] ?? [],
  );
  return { server, shown };
};

/** Every message arrived once and in order, and nobody had to do anything about it. */
const expectOnce = async (setup: Setup, questions: readonly string[]) => {
  const { page, model } = setup;
  await browserExpect(page.getByText("Waiting to send")).toHaveCount(0);
  await browserExpect.poll(async () => (await asked(setup)).shown).toEqual(["first", ...questions]);
  expect((await asked(setup)).server).toEqual(["first", ...questions]);
  expect(model.questions.filter((item) => questions.includes(item))).toEqual(questions);
  await browserExpect(composerOf(page)).toHaveValue("");
  await browserExpect(page.getByRole("alert")).toHaveCount(0);
  await browserExpect(page.getByRole("button", { name: /server state|continue/i })).toHaveCount(0);
};

describe(`Cake on a phone with a bad connection (${engine})`, () => {
  beforeAll(() => mkdir(shots, { recursive: true }));

  it(
    "sends a message once when the server got it but the answer was lost",
    onPhone(async (setup) => {
      const { network, page, model } = setup;
      network.conditions.silentDown = true;
      await send(page, "once");
      await browserExpect.poll(() => model.questions.includes("once")).toBe(true);
      network.cut();
      network.conditions.silentDown = false;
      await answered(page, "once");
      await expectOnce(setup, ["once"]);
    }),
    90_000,
  );

  it(
    "keeps a message in place while disconnected and sends it after several drops",
    onPhone(async (setup) => {
      const { network, page } = setup;
      // Lost on the way: the phone sent it, the server never saw it.
      network.conditions.silentUp = true;
      const connection = network.current()!;
      const sent = connection.receivedFromPhone;
      await send(page, "lost");
      await browserExpect.poll(() => connection.receivedFromPhone).toBeGreaterThan(sent);
      network.conditions.offline = true;
      network.cut();
      network.conditions.silentUp = false;
      await send(page, "later");
      await browserExpect(page.getByText("Waiting to send")).toHaveCount(2);
      await browserExpect(page.getByText("Reconnecting…")).toHaveCount(0);
      await page.screenshot({ path: `${shots}/waiting.png` });
      await browserExpect(page.getByText("Reconnecting…")).toBeVisible();
      await page.screenshot({ path: `${shots}/reconnecting.png` });
      network.conditions.offline = false;
      await browserExpect.poll(() => network.current(), { timeout: 15_000 }).toBeTruthy();
      network.cut();
      await browserExpect.poll(() => network.current(), { timeout: 15_000 }).toBeTruthy();
      await answered(page, "later");
      await expectOnce(setup, ["lost", "later"]);
      await browserExpect(page.getByText("Reconnecting…")).toHaveCount(0);
      await page.screenshot({ path: `${shots}/recovered.png` });
    }),
    120_000,
  );

  it(
    "keeps the same text sent twice as two messages",
    onPhone(async (setup) => {
      const { network, page } = setup;
      network.conditions.offline = true;
      network.cut();
      await send(page, "same");
      await send(page, "same");
      network.conditions.offline = false;
      await browserExpect(page.getByText("Done same.")).toHaveCount(2, { timeout: 30_000 });
      await expectOnce(setup, ["same", "same"]);
    }),
    90_000,
  );

  it(
    "sends messages that waited while the page was reloaded",
    onPhone(async (setup) => {
      const { network, page, model } = setup;
      network.conditions.silentDown = true;
      await send(page, "arrived");
      await browserExpect.poll(() => model.questions.includes("arrived")).toBe(true);
      network.conditions.offline = true;
      network.cut();
      network.conditions.silentDown = false;
      await send(page, "waited");
      await browserExpect(page.getByText("Waiting to send").first()).toBeVisible();
      await page.reload();
      await browserExpect(page.getByText("Waiting to send").first()).toBeVisible();
      network.conditions.offline = false;
      await answered(page, "waited");
      await expectOnce(setup, ["arrived", "waited"]);
    }),
    90_000,
  );

  it(
    "sends waiting messages after the app was closed and opened again",
    onPhone(async (setup) => {
      const { network, page, model, openAgain } = setup;
      network.conditions.silentDown = true;
      await send(page, "arrived");
      await browserExpect.poll(() => model.questions.includes("arrived")).toBe(true);
      network.conditions.offline = true;
      network.cut();
      network.conditions.silentDown = false;
      await send(page, "waited");
      await browserExpect(page.getByText("Waiting to send").first()).toBeVisible();
      await page.close();
      const reopened = await openAgain(page);
      await browserExpect(reopened.getByText("Waiting to send").first()).toBeVisible();
      network.conditions.offline = false;
      await answered(reopened, "waited");
      await expectOnce({ ...setup, page: reopened }, ["arrived", "waited"]);
    }),
    90_000,
  );

  it(
    "sends the messages of two tabs once, also when one of them is closed",
    onPhone(async (setup) => {
      const { network, page, model, openAgain, transcript } = setup;
      const other = await openAgain(page);
      await browserExpect(other.getByText("Done first.")).toBeVisible();
      network.conditions.offline = true;
      network.cut();
      await send(page, "one");
      await send(other, "two");
      await browserExpect(page.getByText("Waiting to send")).toHaveCount(1);
      await browserExpect(other.getByText("Waiting to send")).toHaveCount(1);
      await other.close();
      // The tab that is left shows and sends what the closed one kept.
      await browserExpect(page.getByText("Waiting to send")).toHaveCount(2);
      network.conditions.offline = false;
      await answered(page, "one");
      await answered(page, "two");
      const sent = (await transcript(CAKE_CHAT_SESSION_ID)).filter(({ role }) => role === "user");
      expect(sent.map(({ text }) => text).toSorted()).toEqual([
        "Question first",
        "Question one",
        "Question two",
      ]);
      expect(model.questions.filter((item) => item === "one" || item === "two")).toHaveLength(2);
      await browserExpect(page.getByText("Waiting to send")).toHaveCount(0);
      await browserExpect(composerOf(page)).toHaveValue("");
    }),
    90_000,
  );

  it(
    "keeps waiting messages of an expired sign-in for the same account only",
    onPhone(async (setup) => {
      const { network, page, stop, transcript } = setup;
      network.conditions.offline = true;
      network.cut();
      await send(page, "private");
      await browserExpect(page.getByText("Waiting to send")).toBeVisible();
      await (
        await stop()
      )();
      network.conditions.offline = false;
      const signIn = page.getByRole("button", { name: "Sign in", exact: true });
      await signIn.click();
      await page.getByRole("button", { name: "Use another account" }).click();
      await browserExpect(composerOf(page)).toBeVisible();
      await send(page, "guest");
      await answered(page, "guest");
      const sent = async () => JSON.stringify(await transcript(CAKE_CHAT_SESSION_ID));
      expect(await sent()).not.toContain("Question private");
      await browserExpect(page.getByText("Question private")).toHaveCount(0);

      await page.goto(new URL("/auth/login", page.url()).href);
      await page.getByRole("button", { name: "Sign in with Google" }).click();
      await answered(page, "private");
      expect(await sent()).toContain("Question private");
    }),
    90_000,
  );

  it(
    "deletes waiting messages on sign-out, after a warning",
    onPhone(async (setup) => {
      const { network, page, transcript } = setup;
      network.conditions.offline = true;
      network.cut();
      await send(page, "deleted");
      await browserExpect(page.getByText("Waiting to send")).toBeVisible();
      const rail = await browserRail(page);
      await rail.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("combobox", { name: "Settings section" }).selectOption("network");
      const signOut = page.getByRole("button", { name: "Sign out of Cake" });
      await signOut.click();
      const warning = page.getByRole("alertdialog", { name: "Delete 1 unsent message?" });
      await browserExpect(warning).toBeVisible();
      await page.screenshot({ animations: "disabled", path: `${shots}/sign-out.png` });
      await warning.getByRole("button", { name: "Cancel" }).click();
      expect(await page.evaluate(() => JSON.stringify(localStorage))).toContain("Question deleted");
      await signOut.click();
      await warning.getByRole("button", { name: "Delete and sign out" }).click();
      await browserExpect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
      expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
        "Question deleted",
      );
      network.conditions.offline = false;
      await page.getByRole("button", { name: "Sign in with Google" }).click();
      // Whoever signs in next starts at the beginning, not where the last person was.
      await browserExpect.poll(() => new URL(page.url()).pathname).toBe("/cake-chat");
      await send(page, "after");
      await answered(page, "after");
      expect(JSON.stringify(await transcript(CAKE_CHAT_SESSION_ID))).not.toContain("deleted");
    }),
    90_000,
  );

  it(
    "shows a message that cannot go to its chat anymore, to copy or discard",
    onPhone(async (setup) => {
      const { network, page } = setup;
      network.conditions.offline = true;
      network.cut();
      await send(page, "orphaned");
      await browserExpect(page.getByText("Waiting to send")).toBeVisible();
      // As if its session had been deleted on the computer in the meantime.
      await page.evaluate((sessionId) => {
        const key = Object.keys(localStorage).find((item) => item.includes("message"))!;
        const saved = JSON.parse(localStorage.getItem(key)!);
        localStorage.setItem(
          key,
          JSON.stringify({ ...saved, sessionId, input: { ...saved.input, sessionId } }),
        );
      }, randomUUID());
      await page.reload();
      network.conditions.offline = false;
      const notice = page.getByRole("status").filter({ hasText: "A message was not sent" });
      await browserExpect(notice).toContainText(
        "A message was not sent: This session no longer exists.",
        { timeout: 15_000 },
      );
      await browserExpect(notice).toContainText("Question orphaned");
      await page.screenshot({ path: `${shots}/not-sent.png` });
      await page.reload();
      await browserExpect(notice).toContainText("Question orphaned");
      await notice.getByRole("button", { name: "Discard" }).click();
      await browserExpect(notice).toHaveCount(0);
      await page.reload();
      await browserExpect(composerOf(page)).toBeVisible();
      await browserExpect(notice).toHaveCount(0);
    }),
    90_000,
  );

  it(
    "shows a refused message while its chat is loaded but not on screen",
    onPhone(async (setup) => {
      const { network, page, request } = setup;
      network.conditions.offline = true;
      network.cut();
      await send(page, "unseen");
      await browserExpect(page.getByText("Waiting to send")).toBeVisible();
      const messageId = await page.evaluate(
        () =>
          Object.keys(localStorage)
            .find((key) => key.startsWith("cake.browser.message."))!
            .split("message.")[1]!,
      );
      const rail = await browserRail(page);
      await rail.getByRole("button", { name: "Settings", exact: true }).click();
      await browserExpect(composerOf(page)).toHaveCount(0);
      // The server refuses it from now on.
      const target = { sessionId: CAKE_CHAT_SESSION_ID, messageId };
      expect(await request(sessionChatHandlers["sessionChats.withdrawMessage"](target))).toBe(
        "withdrawn",
      );
      network.conditions.offline = false;
      const notice = page.getByRole("status").filter({ hasText: "A message was not sent" });
      await browserExpect(notice).toContainText("Question unseen", { timeout: 15_000 });
      await page.screenshot({ path: `${shots}/not-sent-unseen.png` });
      await page.getByRole("button", { name: "Back to chat", exact: true }).click();
      await browserExpect(composerOf(page)).toHaveValue("Question unseen");
      await browserExpect(notice).toHaveCount(0);
      expect((await asked(setup)).server).toEqual(["first"]);
    }),
    90_000,
  );

  it(
    "sends a message to a session that was resolved in the meantime, and restores it",
    onPhone(async (setup) => {
      const { network, page, model, request, project, transcript } = setup;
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
      await openBrowserSession(page, sessionId);
      await answered(page, "opening");
      network.conditions.offline = true;
      network.cut();
      await send(page, "resolved");
      await browserExpect(page.getByText("Waiting to send")).toBeVisible();
      await request(projectSessionHandlers["projectSessions.resolve"]({ sessionId }));
      network.conditions.offline = false;
      const questions = async () =>
        (await transcript(sessionId)).filter(({ role }) => role === "user").map(({ text }) => text);
      await browserExpect
        .poll(() => model.questions.includes("resolved"), { timeout: 15_000 })
        .toBe(true);
      const { resolved } = await request(
        projectSessionHandlers["projectSessions.lookup"]({ sessionId }),
      );
      expect(resolved).toBe(false);
      expect(await questions()).toEqual(["Question opening", "Question resolved"]);
      await browserExpect(page.getByText("A message was not sent")).toHaveCount(0);
      await openBrowserSession(page, sessionId);
      await answered(page, "resolved");
      await browserExpect(composerOf(page)).toHaveValue("");
    }),
    90_000,
  );

  it(
    "sends what waited through a backend restart and a new sign-in",
    onPhone(async (setup) => {
      const { network, page, model, stop } = setup;
      network.conditions.silentDown = true;
      await send(page, "accepted");
      await browserExpect.poll(() => model.questions.includes("accepted")).toBe(true);
      const start = await stop();
      network.cut();
      network.conditions.silentDown = false;
      await send(page, "during");
      await start();
      // Cake forgets its sign-ins when it restarts.
      await browserExpect(page.getByText("You're signed out. Sign in to continue.")).toBeVisible({
        timeout: 15_000,
      });
      await browserExpect(page.getByText("Waiting to send").first()).toBeVisible();
      await page.screenshot({ path: `${shots}/signed-out.png` });
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByRole("button", { name: "Sign in with Google" }).click();
      await answered(page, "during");
      const { server } = await asked(setup);
      expect(server).toEqual(["first", "accepted", "during"]);
      await browserExpect.poll(async () => (await asked(setup)).shown).toEqual(server);
      await browserExpect(page.getByText("Waiting to send")).toHaveCount(0);
    }),
    120_000,
  );

  it(
    "sends an attachment once, also after a reload",
    onPhone(async (setup) => {
      const { network, page, model } = setup;
      const attach = async (name: string) => {
        await composerOf(page).evaluate(
          (input, file) => {
            const bytes = Uint8Array.from(atob(file.data), (char) => char.charCodeAt(0));
            const clipboardData = new DataTransfer();
            clipboardData.items.add(new File([bytes], file.name, { type: "image/png" }));
            input.dispatchEvent(
              new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
            );
          },
          { name, data: pixel },
        );
        await browserExpect(page.locator('[data-slot="composer-dock"] img').first()).toBeVisible();
      };
      await attach("one.png");
      network.conditions.silentDown = true;
      // Upload open is a round trip: without its reply the model cannot be called.
      const connection = network.current()!;
      const uploaded = connection.bytesUp;
      await send(page, "attached");
      await browserExpect.poll(() => connection.bytesUp).toBeGreaterThan(uploaded);
      network.cut();
      network.conditions.silentDown = false;
      await answered(page, "attached");
      await attach("two.png");
      network.conditions.offline = true;
      network.cut();
      await send(page, "reattached");
      await browserExpect(page.getByText("Waiting to send")).toBeVisible();
      await page.reload();
      network.conditions.offline = false;
      await answered(page, "reattached");
      expect(model.questions.filter((item) => item.endsWith("ttached"))).toEqual([
        "attached",
        "reattached",
      ]);
      await browserExpect(page.getByRole("alert")).toHaveCount(0);
    }),
    120_000,
  );

  it(
    "treats a repeated steering message, prompt and follow-up as the same message",
    onPhone(async (setup) => {
      const { page, model, request, transcript } = setup;
      model.hold();
      await send(page, "running");
      await browserExpect(page.getByText("Answering running")).toBeVisible();
      const message = (question: string) => ({
        sessionId: CAKE_CHAT_SESSION_ID,
        text: `Question ${question}`,
        attachments: [],
        renderUserMessageAsMarkdown: false,
        clientId: randomUUID(),
      });
      const steer = message("steered");
      const followUp = message("followed");
      const prompt = message("prompted");
      const twice = async (operation: "steer" | "followUp" | "prompt", input: typeof steer) => {
        const name = `sessionChats.${operation}` as const;
        // The first connection is lost while the server still works on the message.
        const lost = request(
          sessionChatHandlers[name](input).pipe(Effect.timeoutOption("1 millis")),
        );
        const answers = await Promise.all(
          [1, 2].map(() => request(sessionChatHandlers[name](input))),
        );
        await lost;
        expect(answers).toEqual([input.clientId, input.clientId]);
      };
      await twice("steer", steer);
      await twice("followUp", followUp);
      await twice("prompt", prompt);
      model.release();
      await answered(page, "prompted");
      await twice("steer", steer);
      const count = async (question: string) =>
        (await transcript(CAKE_CHAT_SESSION_ID)).filter(
          ({ role, text }) => role === "user" && text === `Question ${question}`,
        ).length;
      expect(await Promise.all(["steered", "followed", "prompted"].map(count))).toEqual([1, 1, 1]);
    }),
    90_000,
  );

  it(
    "takes a waiting message back, but only if Cake does not have it",
    onPhone(async (setup) => {
      const { network, page, model } = setup;
      network.conditions.offline = true;
      network.cut();
      // Wait until the page knows it is offline, so the message stays local.
      const reconnecting = page.getByText("Reconnecting…");
      await browserExpect(reconnecting).toBeVisible({ timeout: 15_000 });
      await send(page, "unsent");
      await page.getByRole("button", { name: "Take back" }).click();
      await browserExpect(composerOf(page)).toHaveValue("Question unsent");
      await composerOf(page).fill("");
      network.conditions.offline = false;
      await browserExpect.poll(() => network.current(), { timeout: 15_000 }).toBeTruthy();
      await browserExpect(reconnecting).toHaveCount(0, { timeout: 15_000 });
      network.conditions.silentDown = true;
      await send(page, "had");
      await browserExpect.poll(() => model.questions.includes("had")).toBe(true);
      network.conditions.offline = true;
      network.cut();
      network.conditions.silentDown = false;
      await page.getByRole("button", { name: "Take back" }).click();
      await browserExpect(page.getByText("Cancelling, unless it already arrived")).toBeVisible();
      network.conditions.offline = false;
      await answered(page, "had");
      await expectOnce(setup, ["had"]);
      expect(model.questions).not.toContain("unsent");
      await browserExpect(reconnecting).toHaveCount(0);
      network.conditions.offline = true;
      network.cut();
      // Before the page notices, a message still leaves, and Cake must be asked to take it back.
      await browserExpect(reconnecting).toBeVisible({ timeout: 15_000 });
      await send(page, "one");
      await send(page, "two");
      await composerOf(page).fill("Newer text");
      const takeBack = page.getByRole("button", { name: "Take back" });
      await takeBack.first().click();
      await takeBack.first().click();
      await browserExpect(composerOf(page)).toHaveValue(
        "Newer text\n\nQuestion one\n\nQuestion two",
      );
    }),
    90_000,
  );

  it.each(["both", "up"] as const)(
    "sends within seconds, and once, over a connection that died unnoticed (%s)",
    (directions) =>
      onPhone(async (setup) => {
        const { network, page, model } = setup;
        network.current()!.freeze(directions);
        await send(page, "stuck");
        await browserExpect
          .poll(() => model.questions.includes("stuck"), { timeout: 10_000 })
          .toBe(true);
        await answered(page, "stuck");
        await expectOnce(setup, ["stuck"]);
      })(),
    90_000,
  );

  it(
    "cancels a queued message over a connection that died unnoticed",
    onPhone(async (setup) => {
      const { network, page, model, logged } = setup;
      model.hold();
      await send(page, "running");
      await browserExpect(page.getByText("Answering running")).toBeVisible();
      network.current()!.freeze("both");
      await send(page, "cancelled");
      await page.getByRole("button", { name: /^Cancel queued message/ }).click();
      // At once, long before the page knows whether Cake has it.
      await browserExpect(page.getByText("Cancelling…")).toBeVisible({ timeout: 1_000 });
      await page.screenshot({ path: `${shots}/cancelling.png` });
      await browserExpect(composerOf(page)).toHaveValue("Question cancelled", { timeout: 12_000 });
      await browserExpect(page.getByText("Cancelling…")).toHaveCount(0);
      await composerOf(page).fill("");
      model.release();
      await answered(page, "running");
      await send(page, "next");
      await answered(page, "next");
      await expectOnce(setup, ["running", "next"]);
      const reports = () =>
        logged.filter((line) => Array.isArray(line) && line[0] === "Message left a browser");
      await browserExpect.poll(() => reports().length).toBe(4);
      expect(reports()[2]).toEqual([
        "Message left a browser",
        expect.objectContaining({
          turnRunning: true,
          outcome: "cancelled",
          attempts: 1,
          lostConnections: expect.any(Number),
          noConnectionMs: expect.any(Number),
          answerMs: expect.any(Number),
          cancelAfterMs: expect.any(Number),
          cancelTookMs: expect.any(Number),
        }),
      ]);
      expect(
        JSON.stringify([
          ...reports(),
          ...logged.filter((line) => String(line).startsWith("Message received")),
        ]),
      ).not.toContain("Question");
    }),
    90_000,
  );

  /** The agent works, and the next message reaches the Mac's queue without the page hearing it. */
  const queueUnheard = async (setup: Setup, question: string) => {
    const { network, page, model } = setup;
    model.hold();
    await send(page, "running");
    await browserExpect(page.getByText("Answering running")).toBeVisible();
    network.current()!.freeze("down");
    await send(page, question);
    await browserExpect
      .poll(() => queued(setup), { timeout: 10_000 })
      .toEqual([`Question ${question}`]);
  };
  const queued = async ({ request }: Setup) =>
    (
      await request(
        sessionChatHandlers["sessionChats.listQueuedMessages"]({ sessionId: CAKE_CHAT_SESSION_ID }),
      )
    ).followUp;
  const cancelQueued = (page: Page) =>
    page.getByRole("button", { name: /^Cancel queued message/ }).click();
  /** One press was enough: the message is nowhere but in the message box. */
  const expectTakenBack = async (setup: Setup, question: string) => {
    const { page, model } = setup;
    await browserExpect(composerOf(page)).toHaveValue(`Question ${question}`, { timeout: 20_000 });
    await browserExpect(page.getByRole("button", { name: /^Cancel queued message/ })).toHaveCount(
      0,
    );
    await browserExpect(page.getByText("Already sent")).toHaveCount(0);
    expect(await queued(setup)).toEqual([]);
    model.release();
    await answered(page, "running");
    await send(page, "next");
    await answered(page, "next");
    expect(model.questions).toContain("next");
    expect(model.questions).not.toContain(question);
  };

  it(
    "removes a cancelled message from the Mac's queue with one press",
    onPhone(async (setup) => {
      const { page } = setup;
      await queueUnheard(setup, "waiting");
      await cancelQueued(page);
      await browserExpect(page.getByText("Cancelling…")).toBeVisible();
      await browserExpect(composerOf(page)).toHaveValue("Question waiting", { timeout: 12_000 });
      await page.screenshot({ path: `${shots}/taken-back.png` });
      await expectTakenBack(setup, "waiting");
      await expectOnce(setup, ["running", "next"]);
    }),
    90_000,
  );

  it(
    "returns the text of a message that the page already showed in the queue",
    onPhone(async (setup) => {
      const { network, page, model } = setup;
      model.hold();
      await send(page, "running");
      await browserExpect(page.getByText("Answering running")).toBeVisible();
      for (const question of ["connected", "disconnected"]) {
        await send(page, question);
        // Only a row that Cake confirmed can be edited.
        await browserExpect(
          page.getByRole("button", { name: /^Edit queued prompt/ }),
        ).toBeEnabled();
        if (question === "disconnected") {
          network.conditions.offline = true;
          network.cut();
          await cancelQueued(page);
          await browserExpect(page.getByText("Cancelling…")).toBeVisible();
          network.conditions.offline = false;
          break;
        }
        await cancelQueued(page);
        await browserExpect(composerOf(page)).toHaveValue(`Question ${question}`);
      }
      await expectTakenBack(setup, "disconnected");
      expect(model.questions).not.toContain("connected");
      await expectOnce(setup, ["running", "next"]);
    }),
    90_000,
  );

  for (const reload of [false, true])
    it(
      `removes a message from the Mac's queue that was cancelled while the connection was down${reload ? ", also after a reload" : ""}`,
      onPhone(async (setup) => {
        const { network, page } = setup;
        await queueUnheard(setup, "waiting");
        network.conditions.offline = true;
        network.cut();
        await browserExpect(page.getByText("Waiting to send")).toBeVisible();
        await page.getByRole("button", { name: /^Cancel queued message/ }).click();
        await browserExpect(page.getByText("Cancelling…")).toBeVisible();
        if (reload) {
          await page.reload();
          await browserExpect(page.getByText(/^Cancelling/)).toBeVisible();
        }
        expect(await queued(setup)).toEqual(["Question waiting"]);
        network.conditions.offline = false;
        await expectTakenBack(setup, "waiting");
        await expectOnce(setup, ["running", "next"]);
      }),
      90_000,
    );

  it(
    "says that the agent already had a message when it is cancelled",
    onPhone(async (setup) => {
      const { network, page, model } = setup;
      await queueUnheard(setup, "taken");
      network.conditions.offline = true;
      network.cut();
      await cancelQueued(page);
      // The agent takes it before the cancel arrives.
      model.release();
      await browserExpect.poll(() => model.questions.includes("taken")).toBe(true);
      network.conditions.offline = false;
      await browserExpect(page.getByText("Already sent")).toBeVisible({ timeout: 20_000 });
      await page.screenshot({ path: `${shots}/already-sent.png` });
      await answered(page, "taken");
      await expectOnce(setup, ["running", "taken"]);
    }),
    90_000,
  );

  it(
    "shows the one outcome of a cancel that meets the agent",
    onPhone(async (setup) => {
      const { page, model } = setup;
      const arrived: string[] = [];
      const outcomes = new Set<string>();
      // When the press comes after the agent's answer ends. Each round halves the time between a
      // press that won and one that lost.
      let [early, late] = [-1_000, 400];
      for (let round = 0; round < 8; round++) {
        const delay = (early + late) / 2;
        const [running, raced] = [`running${round}`, `raced${round}`];
        model.hold();
        await send(page, running);
        await browserExpect(page.getByText(`Answering ${running}`)).toBeVisible();
        await send(page, raced);
        const wait = (ms: number) => pause(Math.max(0, ms));
        await Promise.all([
          wait(-delay).then(() => model.release()),
          wait(delay).then(() =>
            // The agent can take the row away before the press.
            cancelQueued(page).catch(() => undefined),
          ),
        ]);
        arrived.push(running);
        await answered(page, running);
        await browserExpect(page.getByText(/^Cancelling/)).toHaveCount(0);
        await browserExpect(
          page.getByRole("button", { name: /^Cancel queued message/ }),
        ).toHaveCount(0);
        // test-time: measurement — A message that was removed would reach the model within this time.
        await pause(500);
        const sent = model.questions.includes(raced);
        outcomes.add(sent ? "sent" : "taken back");
        if (sent) late = delay;
        else early = delay;
        if (sent) {
          arrived.push(raced);
          await answered(page, raced);
        }
        // It is with the agent or in the message box: never in both, and never gone.
        await browserExpect(composerOf(page)).toHaveValue(sent ? "" : `Question ${raced}`);
        await composerOf(page).fill("");
      }
      expect([...outcomes].toSorted()).toEqual(["sent", "taken back"]);
      expect((await asked(setup)).server).toEqual(["first", ...arrived]);
    }),
    120_000,
  );

  it(
    "sends and cancels at once while a large chat is still arriving slowly",
    onPhone(async (setup) => {
      const { network, page, model, projectChatId, transcript } = setup;
      Object.assign(network.conditions, { downBytesPerSecond: 20_000 });
      const connections = network.connections.length;
      const rail = await browserRail(page);
      await rail.getByRole("button", { name: "Open Project Chat for Project" }).first().click();
      await browserExpect(composerOf(page)).toBeVisible({ timeout: 60_000 });
      await send(page, "slow");
      await browserExpect
        .poll(() => model.questions.includes("slow"), { timeout: 5_000 })
        .toBe(true);
      await answered(page, "slow");
      await send(page, "last");
      await answered(page, "last");
      const sent = (await transcript(projectChatId)).filter(({ text }) => /^Question /.test(text));
      expect(sent.map(({ text }) => text)).toEqual(["Question slow", "Question last"]);
      // The slow connection was not taken for a dead one.
      expect(network.connections).toHaveLength(connections);
    }),
    120_000,
  );

  it(
    "keeps a cancelled message back and sends the other one after a reload and a restart",
    onPhone(async (setup) => {
      const { network, page, model, stop } = setup;
      network.current()!.freeze("both");
      network.conditions.offline = true;
      await send(page, "cancelled");
      await send(page, "kept");
      // Cake may have the first one, so only Cake can tell.
      await browserExpect(page.getByText("Waiting to send")).toHaveCount(2, { timeout: 12_000 });
      await page.getByRole("button", { name: "Take back" }).first().click();
      await browserExpect(page.getByText("Cancelling, unless it already arrived")).toBeVisible();
      await page.reload();
      await browserExpect(page.getByText("Cancelling, unless it already arrived")).toBeVisible();
      await (
        await stop()
      )();
      network.conditions.offline = false;
      await page.getByRole("button", { name: "Sign in", exact: true }).click({ timeout: 20_000 });
      await page.getByRole("button", { name: "Sign in with Google" }).click();
      await answered(page, "kept");
      await browserExpect(composerOf(page)).toHaveValue("Question cancelled");
      expect((await asked(setup)).server).toEqual(["first", "kept"]);
      expect(model.questions).not.toContain("cancelled");
    }),
    120_000,
  );

  it(
    "starts a new session with a message that waited across a reload",
    onPhone(async (setup) => {
      const { network, page, model, transcript } = setup;
      // The model is also asked for a title, so only the transcript tells what was sent.
      const expectOneTurn = async (sessionId: string, question: string) => {
        const messages = await transcript(sessionId);
        expect(messages.filter(({ role }) => role === "user")).toEqual([
          { role: "user", text: `Question ${question}` },
        ]);
        expect(messages.filter(({ role }) => role === "assistant")).toHaveLength(1);
      };
      const start = async (question: string, breakNetwork: () => void) => {
        const rail = await browserRail(page);
        await rail.getByRole("button", { name: "New session" }).first().click();
        await page
          .getByRole("dialog", { name: "New session", exact: true })
          .getByRole("option", { name: /^project(?: |$)/i })
          .click();
        await browserExpect(page.getByText("What should we build in")).toBeVisible();
        breakNetwork();
        if (network.conditions.offline)
          await browserExpect(page.getByText("Reconnecting…")).toBeVisible({ timeout: 15_000 });
        await send(page, question);
        const workspace = page.locator('[data-slot="workspace"]');
        return (await workspace.getAttribute("data-session-id")) ?? "";
      };
      const started = await start("started", () => {
        network.conditions.silentDown = true;
      });
      await browserExpect.poll(() => model.questions.includes("started")).toBe(true);
      network.conditions.offline = true;
      network.cut();
      network.conditions.silentDown = false;
      await page.reload();
      network.conditions.offline = false;
      await openBrowserSession(page, started);
      await answered(page, "started");
      await expectOneTurn(started, "started");
      const unstarted = await start("unstarted", () => {
        network.conditions.offline = true;
        network.cut();
      });
      await browserExpect(page.getByText("Waiting to send")).toBeVisible();
      await page.reload();
      network.conditions.offline = false;
      await openBrowserSession(page, unstarted);
      await answered(page, "unstarted");
      await expectOneTurn(unstarted, "unstarted");
      for (const reload of [false, true]) {
        const [one, two] = reload ? ["three", "four"] : ["one", "two"];
        const both = await start(one!, () => {
          network.conditions.offline = true;
          network.cut();
        });
        await send(page, two!);
        await browserExpect(page.getByText("Waiting to send")).toHaveCount(2);
        if (reload) await page.reload();
        network.conditions.offline = false;
        if (reload) await openBrowserSession(page, both);
        await answered(page, two!);
        const sent = (await transcript(both)).filter(({ role }) => role === "user");
        expect(sent.map(({ text }) => text)).toEqual([`Question ${one}`, `Question ${two}`]);
        await browserExpect(composerOf(page)).toHaveValue("");
      }
      await browserExpect(page.getByText("Waiting to send")).toHaveCount(0);
      await browserExpect(page.getByRole("alert")).toHaveCount(0);
    }),
    120_000,
  );

  it(
    "resumes a long chat on a slow connection without sending it again",
    onPhone(async (setup) => {
      const { network, page } = setup;
      Object.assign(network.conditions, { downBytesPerSecond: 20_000, upBytesPerSecond: 20_000 });
      const rail = await browserRail(page);
      await rail.getByRole("button", { name: "Open Project Chat for Project" }).first().click();
      await browserExpect(page.getByText("Earlier answer 299")).toBeVisible({ timeout: 60_000 });
      // test-time: measurement — Include the tail of the throttled first load in its byte budget.
      await pause(2_000);
      const loading = network.current();
      expect(loading?.closedAt).toBeUndefined();
      const transcript = page.locator(".transcript").first();
      await transcript.evaluate((element) => element.scrollBy(0, -3_000));
      // test-time: measurement — Include the bytes fetched by the scroll before sampling the reconnect.
      await pause(1_000);
      /** The first message on the screen, and where it is. */
      const reading = () =>
        transcript.evaluate((element) => {
          const { top } = element.getBoundingClientRect();
          const items = [...element.querySelectorAll('[data-slot="message"]')];
          const first = items.find((item) => item.getBoundingClientRect().top > top + 80);
          return first && [first.textContent, Math.round(first.getBoundingClientRect().top)];
        });
      const before = await reading();
      expect(before?.[0]).toMatch(/Earlier/);
      network.cut();
      await browserExpect
        .poll(() => network.current() !== undefined, { timeout: 15_000 })
        .toBe(true);
      // test-time: measurement — Include late traffic in the resumed connection’s transfer budget.
      await pause(8_000);
      const resumed = network.current();
      expect(await reading()).toEqual(before);
      expect(resumed?.bytesDown).toBeLessThan(loading!.bytesDown / 3);
      await page.locator("[data-chat-scroll-to-bottom]").click();
      await send(page, "resumed");
      await answered(page, "resumed");
    }),
    150_000,
  );

  it(
    "finishes a long answer through throttling, delay, random drops and a suspended page",
    onPhone(async (setup) => {
      const { network, page, projectChatId, transcript } = setup;
      const rail = await browserRail(page);
      await rail.getByRole("button", { name: "Open Project Chat for Project" }).first().click();
      await browserExpect(page.getByText("Earlier answer 299")).toBeVisible();
      Object.assign(network.conditions, {
        downBytesPerSecond: 60_000,
        upBytesPerSecond: 60_000,
        delayMs: 80,
      });
      const questions = ["a1", "a2", "long12", "a3", "a4"];
      let seed = 7;
      const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
      let running = true;
      const drops = (async () => {
        while (running) {
          // test-time: measurement — The network chaos exercise varies inter-disconnect time.
          await pause(800 + random() * 2_500);
          network.cut();
        }
      })();
      for (const question of questions) {
        await send(page, question);
        // test-time: measurement — Vary user think time independently of the network cuts.
        await pause(random() * 1_500);
      }
      // A suspended page neither receives nor learns that its connection ended.
      network.conditions.silentDown = true;
      network.conditions.silentUp = true;
      // test-time: measurement — Simulate three seconds of blackholed packets in both directions.
      await pause(3_000);
      network.conditions.silentDown = false;
      network.conditions.silentUp = false;
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      // test-time: measurement — Keep injecting drops after the page resumes to stress delivery under churn.
      await pause(12_000);
      running = false;
      await drops;
      await answered(page, "a4").finally(() => {
        network.cut();
        console.log(
          network.connections
            .map((c) =>
              [
                Math.round(((c.closedAt ?? Date.now()) - c.openedAt) / 100) / 10,
                c.bytesDown,
                c.bytesUp,
              ].join("/"),
            )
            .join(" "),
        );
      });
      const server = await transcript(projectChatId);
      const sent = server
        .filter(({ role, text }) => role === "user" && text.startsWith("Question "))
        .map(({ text }) => text.slice(9));
      expect(sent).toEqual(questions);
      // The page shows what the server has, word for word.
      const words = (text: string) => [...text.matchAll(/long12w(\d+)/g)].map(([, word]) => word);
      const answer = server.find(({ text }) => text.includes("Done long12"))?.text ?? "";
      expect(words(answer)).toHaveLength(480);
      const shown = page.locator('[data-slot="message"]').filter({ hasText: "long12w0" });
      await browserExpect.poll(async () => words(await shown.innerText())).toEqual(words(answer));
      await browserExpect(page.getByText("Waiting to send")).toHaveCount(0);
      await browserExpect(page.getByRole("alert")).toHaveCount(0);
      await browserExpect(composerOf(page)).toHaveValue("");
      await page.screenshot({ path: `${shots}/after-bad-network.png` });
    }),
    180_000,
  );
});
