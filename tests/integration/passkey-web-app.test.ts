import { resolve } from "node:path";
import { it } from "@effect/vitest";
import { chromium, devices, expect as browserExpect, type Page } from "@playwright/test";
import { Effect, Option, Stream } from "effect";
import { expect } from "vitest";
import type { DesktopSharing } from "../../src/services/electron/DesktopSharing";
import { viewTabs } from "./fixtures/browser-navigation";
import { browserBackendAdapter, browserTestModel } from "./fixtures/browser-backend";
import { httpsProxy } from "./fixtures/https-proxy";
import { makePasskeyDevice } from "./fixtures/passkey-device";
import { signedInSharing } from "./fixtures/signed-in-sharing";

/** Google's own page can't run here. Its answer is posted from Cake's page instead. */
const googleScript = `
  const { login_uri, nonce } = document.querySelector("#g_id_onload").dataset;
  const button = document.createElement("button");
  button.textContent = "Sign in with Google";
  Object.assign(button.style, { width: "240px", height: "40px" });
  button.onclick = () => {
    document.cookie = "g_csrf_token=csrf; path=/; secure; samesite=none";
    const form = Object.assign(document.createElement("form"), { method: "post", action: login_uri });
    const email = "owner@gmail.com";
    const credential = JSON.stringify({ sub: email, email, email_verified: true, nonce });
    for (const [name, value] of Object.entries({ credential, g_csrf_token: "csrf" }))
      form.append(Object.assign(document.createElement("input"), { type: "hidden", name, value }));
    document.body.append(form);
    form.submit();
  };
  document.querySelector(".g_id_signin").append(button);`;

/** The built web app behind HTTPS, with sharing's real listener, sign-in and files. */
const setup = Effect.fn("PasskeyWebAppTest.setup")(function* (google: boolean) {
  const proxy = yield* Effect.acquireRelease(
    Effect.promise(() => httpsProxy()),
    (value) => Effect.promise(() => value.close()),
  );
  // A passkey needs a name: it can't belong to an IP address.
  const origin = proxy.origin.replace("127.0.0.1", "localhost");
  const f = yield* signedInSharing({
    origin,
    assets: resolve("out/browser"),
    backend: {
      adapter: browserBackendAdapter("/project", false, []).adapter,
      models: [browserTestModel],
    },
  });
  proxy.route(f.port);
  const { sharing } = yield* f.start();
  const { google: account, ...withoutGoogle } = f.input;
  yield* sharing.configure(google ? { ...withoutGoogle, google: account! } : withoutGoogle);
  const browser = yield* Effect.acquireRelease(
    Effect.promise(() =>
      chromium.launch({
        channel: "chromium-headless-shell",
        args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"],
      }),
    ),
    (value) => Effect.promise(() => value.close()),
  );
  const run = Effect.runPromise;
  return {
    origin,
    sharing,
    device: async (options: Parameters<typeof browser.newContext>[0]) => {
      const device = await makePasskeyDevice(browser, options);
      await device.context.route("https://accounts.google.com/gsi/client", (route) =>
        route.fulfill({ contentType: "text/javascript", body: googleScript }),
      );
      return device;
    },
    code: () => run(sharing.startPasskeySetup()).then(({ url }) => url),
    passkeys: (service: DesktopSharing["Service"]) =>
      run(service.observePasskeys().pipe(Stream.runHead, Effect.map(Option.getOrThrow))),
    run,
  };
});
const appOpen = async (page: Page) =>
  browserExpect(
    page.locator('[data-slot="shell-workspace-toggle"]').or(viewTabs(page)),
  ).toBeVisible({
    timeout: 15_000,
  });

it.live(
  "a phone added from the code opens Cake, and is signed out while connected when it is removed",
  () =>
    Effect.gen(function* () {
      const f = yield* setup(false);
      yield* Effect.promise(async () => {
        const phone = await f.device(devices["iPhone 15"]);
        await phone.tab.goto(f.origin);
        await browserExpect(phone.tab.getByRole("heading")).toHaveText("Sign in to Cake");
        await browserExpect(phone.button).toHaveText(["Sign in with a passkey"]);

        await phone.tab.goto(await f.code());
        await phone.button.click();
        await appOpen(phone.tab);
        const { passkeys } = await f.passkeys(f.sharing);
        expect(passkeys).toMatchObject([{ name: "iPhone", works: true }]);

        // Signing in comes back to the page that was asked for.
        await phone.context.clearCookies();
        // The open page can notice that it is signed out and reload, which cancels this navigation.
        await browserExpect(async () => {
          await phone.tab.goto(`${f.origin}/settings/network`);
        }).toPass({ timeout: 20_000 });
        await phone.button.click();
        const list = phone.tab.getByRole("region", { name: "Signed-in browsers" });
        await browserExpect(list.getByText("Passkey “iPhone”")).toHaveCount(2);
        await browserExpect(list.getByText("This browser")).toHaveCount(1);
        // Passkeys are managed only at the Mac.
        await browserExpect(phone.tab.getByRole("region", { name: "Passkeys" })).toHaveCount(0);
        await browserExpect(phone.tab.getByRole("button", { name: "Add a device" })).toHaveCount(0);

        await f.run(f.sharing.removePasskey({ id: passkeys[0]!.id }));
        await browserExpect(
          phone.tab.getByText("You're signed out.", { exact: false }),
        ).toBeVisible();
        await phone.tab.goto(f.origin);
        await phone.button.click();
        await browserExpect(phone.status).toContainText("couldn’t verify");
        expect(phone.problems).toEqual([]);
      });
    }),
  60_000,
);

it.live(
  "one page signs in with a passkey or with Google",
  () =>
    Effect.gen(function* () {
      const f = yield* setup(true);
      yield* Effect.promise(async () => {
        const laptop = await f.device({});
        await laptop.tab.goto(f.origin);
        await laptop.tab.getByRole("button", { name: "Sign in with Google" }).click();
        await appOpen(laptop.tab);

        const phone = await f.device(devices["iPhone 15"]);
        await phone.tab.goto(await f.code());
        await phone.button.click();
        await appOpen(phone.tab);
        await phone.context.clearCookies();
        await phone.tab.goto(f.origin);
        await phone.tab.getByRole("button", { name: "Sign in with a passkey" }).click();
        await appOpen(phone.tab);

        const { browsers } = await f.run(
          f.sharing
            .observeSignedInBrowsers(undefined)
            .pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
        );
        expect(new Set(browsers.map(({ account }) => account))).toEqual(
          new Set(["owner@gmail.com", "iPhone"]),
        );
        const { passkeys } = await f.passkeys(f.sharing);
        await f.run(f.sharing.removePasskey({ id: passkeys[0]!.id }));
        await browserExpect(
          phone.tab.getByText("You're signed out.", { exact: false }),
        ).toBeVisible();
        await laptop.tab.reload();
        await appOpen(laptop.tab);
        expect([...laptop.problems, ...phone.problems]).toEqual([]);
      });
    }),
  60_000,
);

const shots = ".visual-captures/passkeys";
const sizes = { desktop: { viewport: { width: 1280, height: 800 } }, phone: devices["iPhone 15"] };

it.live(
  "the pages before sign-in fit a phone and a desktop, in light and dark",
  () =>
    Effect.gen(function* () {
      const f = yield* setup(true);
      const withoutGoogle = yield* setup(false);
      yield* Effect.promise(async () => {
        const code = await f.code();
        for (const [size, options] of Object.entries(sizes))
          for (const colorScheme of ["light", "dark"] as const) {
            const { tab, context } = await f.device({ ...options, colorScheme });
            for (const [name, url] of [
              ["sign-in", withoutGoogle.origin],
              ["sign-in-google", f.origin],
              ["setup", code],
            ] as const) {
              await tab.goto(url);
              await browserExpect(tab.locator("button.action")).toBeEnabled();
              if (name === "sign-in-google")
                await tab.getByRole("button", { name: "Sign in with Google" }).waitFor();
              expect(
                await tab.evaluate(() => {
                  const { scrollWidth, scrollHeight } = document.documentElement;
                  return scrollWidth <= innerWidth && scrollHeight <= innerHeight;
                }),
              ).toBe(true);
              await tab.screenshot({ path: `${shots}/${name}-${size}-${colorScheme}.png` });
            }
            await context.close();
          }
      });
    }),
  60_000,
);
