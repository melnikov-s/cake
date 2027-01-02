import { resolve } from "node:path";
import { it } from "@effect/vitest";
import { chromium, devices, expect as browserExpect, type Page } from "@playwright/test";
import { Effect } from "effect";
import { expect } from "vitest";
import { phoneLayoutProblems, browserRail } from "./fixtures/browser-navigation";
import { browserBackendAdapter, browserTestModel } from "./fixtures/browser-backend";
import { httpsProxy } from "./fixtures/https-proxy";
import { pencil } from "./fixtures/pencil";
import { iPhone, mac, signedInSharing } from "./fixtures/signed-in-sharing";

it.live(
  "the web app lists the signed-in browsers and signs them out",
  () =>
    Effect.gen(function* () {
      const proxy = yield* Effect.acquireRelease(
        Effect.promise(() => httpsProxy()),
        (value) => Effect.promise(() => value.close()),
      );
      const f = yield* signedInSharing({
        origin: proxy.origin,
        assets: resolve("out/browser"),
        backend: {
          adapter: browserBackendAdapter("/project", false, []).adapter,
          models: [browserTestModel],
        },
      });
      proxy.route(f.port);
      const { sharing } = yield* f.start();
      yield* sharing.configure(f.input);
      yield* f.attempt(mac, { email: "stranger@gmail.com" });
      const [phoneCookie, laptopCookie] = [yield* f.signIn(iPhone), yield* f.signIn(mac)];
      const browser = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ channel: "chromium-headless-shell" })),
        (value) => Effect.promise(() => value.close()),
      );
      const open = async (cookie: string, device: Parameters<typeof browser.newContext>[0]) => {
        const context = await browser.newContext({ ...device, ignoreHTTPSErrors: true });
        context.setDefaultTimeout(15_000);
        const [name, value] = cookie.split("=") as [string, string];
        await context.addCookies([{ name, value, url: proxy.origin, secure: true }]);
        const page = await context.newPage();
        await page.goto(proxy.origin);
        return page;
      };
      const openList = async (page: Page) => {
        await (
          await browserRail(page)
        )
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        const section = page.getByRole("combobox", { name: "Settings section" });
        const network = page.getByRole("button", { name: "Network & privacy" });
        await browserExpect(section.or(network).first()).toBeVisible();
        if (await section.isVisible()) await section.selectOption("network");
        else await network.click();
        return page.getByRole("region", { name: "Signed-in browsers" });
      };
      yield* Effect.promise(async () => {
        const phone = await open(phoneCookie, devices["iPhone 15"]);
        const laptop = await open(laptopCookie, { viewport: { width: 1194, height: 834 } });
        const onPhone = await openList(phone);
        await browserExpect(onPhone.getByText("Connected", { exact: true })).toHaveCount(2);
        await browserExpect(onPhone.getByText("This browser")).toHaveCount(1);
        await onPhone.getByRole("button", { name: "Recent sign-ins" }).click();
        await browserExpect(onPhone.getByText("Refused: account not approved")).toBeVisible();
        const problems = await phoneLayoutProblems(phone);
        expect(
          problems.filter((problem) => /"(?:sign|recent|allow)|sideways/i.test(problem)),
        ).toEqual([]);

        const list = await openList(laptop);
        const time = list.locator("time").first();
        const exact = await time.evaluate((element) =>
          new Date(element.getAttribute("datetime")!).toLocaleString(),
        );
        await pencil(laptop).hover(time);
        await browserExpect(laptop.getByRole("tooltip")).toHaveText(exact);
        // A screen reader says it after the short time.
        await browserExpect(time).toHaveAttribute("aria-description", exact);
        await laptop.screenshot({ path: ".visual-captures/ipad-hover-exact-time.png" });
        await pencil(laptop).lift();

        await list.getByRole("button", { name: "Sign out Safari on iPhone" }).click();
        const question = laptop.getByRole("alertdialog", { name: "Sign out Safari on iPhone?" });
        await browserExpect(question).toContainText("can sign in again");
        await question.getByRole("checkbox", { name: "Also stop new sign-ins" }).check();
        await browserExpect(question).toContainText("until you allow it at the Mac");
        await question.getByRole("button", { name: "Sign out", exact: true }).click();
        await browserExpect(question).toHaveCount(0);
        await browserExpect(
          list.getByRole("button", { name: "Sign out Safari on iPhone" }),
        ).toHaveCount(0);
        await browserExpect(list.getByText("New sign-ins are stopped")).toBeVisible();
        await browserExpect(list.getByRole("button", { name: "Allow again" })).toHaveCount(0);
        await browserExpect(phone.getByText("You're signed out.", { exact: false })).toBeVisible();

        // Signing itself out ends the connection before the answer, which is no failure.
        await browserExpect(
          list.getByRole("button", { name: "Sign out Chrome on Mac" }),
        ).toHaveCount(0);
        await list.getByRole("button", { name: "Sign out all" }).click();
        const last = laptop.getByRole("alertdialog", { name: "Sign out all browsers?" });
        await browserExpect(last).toContainText("This includes the browser you are using.");
        await last.getByRole("button", { name: "Sign out all", exact: true }).click();
        await browserExpect(last).toHaveCount(0);
        await browserExpect(laptop.getByText("You're signed out.", { exact: false })).toBeVisible();
        await browserExpect(laptop.getByText("connection was lost")).toHaveCount(0);
      });
      expect(yield* f.status(laptopCookie)).toBe(401);
    }),
  60_000,
);
