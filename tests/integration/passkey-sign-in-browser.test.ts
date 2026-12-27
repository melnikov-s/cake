import { it } from "@effect/vitest";
import { chromium, expect as browserExpect } from "@playwright/test";
import { Effect } from "effect";
import { expect } from "vitest";
import { httpsProxy } from "./fixtures/https-proxy";
import { makePasskeyDevice } from "./fixtures/passkey-device";
import { makePasskeyHost } from "./fixtures/passkey-host";

const setup = Effect.fn("PasskeyBrowserTest.setup")(function* () {
  const requests: { method?: string; url?: string; referer?: string }[] = [];
  const proxy = yield* Effect.acquireRelease(
    Effect.promise(() =>
      httpsProxy({
        onRequest: ({ method, url, headers }) =>
          requests.push({ method, url, referer: headers.referer }),
      }),
    ),
    (value) => Effect.promise(() => value.close()),
  );
  const host = yield* makePasskeyHost((port) => {
    proxy.route(port);
    // A passkey needs a name: it can't belong to an IP address.
    return proxy.origin.replace("127.0.0.1", "localhost");
  });
  const browser = yield* Effect.acquireRelease(
    Effect.promise(() =>
      chromium.launch({
        channel: "chromium-headless-shell",
        args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"],
      }),
    ),
    (value) => Effect.promise(() => value.close()),
  );
  return { ...host, requests, device: () => makePasskeyDevice(browser) };
});

it.live("adds a phone from the scanned code, and signs in with its passkey", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const phone = yield* Effect.promise(() => f.device());
    const { url } = f.registry.startSetup(f.origin);
    const code = new URL(url).hash.slice(1);
    yield* Effect.promise(async () => {
      await phone.tab.goto(url);
      await browserExpect(phone.tab.getByRole("heading")).toHaveText("Add this device to Cake");
      expect(phone.tab.url()).toBe(`${f.origin}/auth/setup`);
      await phone.button.click();
      await browserExpect(phone.tab.locator("body")).toHaveText("Private Cake");
      expect(await phone.passkeys()).toMatchObject([
        { rpId: "localhost", isResidentCredential: true },
      ]);
      expect(f.registry.describe(f.origin).passkeys).toMatchObject([
        { name: "iPhone", works: true },
      ]);
      // Neither an address nor a referrer ever held the code.
      expect(JSON.stringify(f.requests)).not.toContain(code);

      await phone.context.clearCookies();
      await phone.tab.goto(`${f.origin}/auth/login`);
      await phone.button.click();
      await browserExpect(phone.tab.locator("body")).toHaveText("Private Cake");
      expect(phone.problems).toEqual([]);
    });
    // Removing it signs the phone out, though the phone still offers the passkey.
    yield* f.registry.remove(f.registry.describe(f.origin).passkeys[0]!.id);
    yield* Effect.promise(async () => {
      await phone.tab.reload();
      await browserExpect(phone.tab.getByRole("heading")).toHaveText("Sign in to Cake");
      await phone.button.click();
      await browserExpect(phone.status).toContainText("couldn’t verify");
    });
  }),
);

it.live("explains a code that no longer works, and a page opened without one", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const phone = yield* Effect.promise(() => f.device());
    const { url } = f.registry.startSetup(f.origin);
    f.registry.cancelSetup();
    yield* Effect.promise(async () => {
      for (const address of [url, `${f.origin}/auth/setup`]) {
        await phone.tab.goto(address);
        await browserExpect(phone.status).toContainText("code no longer works");
        await browserExpect(phone.button).toBeDisabled();
      }
      // A new code scanned into the same tab.
      await phone.tab.goto(f.registry.startSetup(f.origin).url);
      await phone.button.click();
      await browserExpect(phone.tab.locator("body")).toHaveText("Private Cake");
      expect(phone.problems).toEqual([]);
    });
  }),
);

it.live("takes the code out of the address also in a browser without passkeys", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const { tab, status, button } = yield* Effect.promise(() => f.device());
    const { url } = f.registry.startSetup(f.origin);
    yield* Effect.promise(async () => {
      await tab.addInitScript(() => Reflect.deleteProperty(window, "PublicKeyCredential"));
      await tab.goto(url);
      await browserExpect(status).toContainText("can’t use passkeys");
      await browserExpect(button).toBeDisabled();
      expect(tab.url()).toBe(`${f.origin}/auth/setup`);
      // Scanned again in the open tab.
      await tab.evaluate((again) => location.assign(again), url);
      await browserExpect.poll(() => tab.url()).toBe(`${f.origin}/auth/setup`);
      await browserExpect(status).toContainText("can’t use passkeys");
    });
  }),
);

it.live("needs the device to recognize the owner, and lets them try again", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const phone = yield* Effect.promise(() => f.device());
    yield* Effect.promise(async () => {
      await phone.recognizesOwner(false);
      await phone.tab.goto(f.registry.startSetup(f.origin).url);
      await phone.button.click();
      await browserExpect(phone.status).toHaveText("No passkey was created.");
      expect(f.registry.describe(f.origin).passkeys).toEqual([]);
      await phone.recognizesOwner(true);
      await phone.button.click();
      await browserExpect(phone.tab.locator("body")).toHaveText("Private Cake");

      await phone.context.clearCookies();
      await phone.recognizesOwner(false);
      await phone.tab.goto(`${f.origin}/auth/login`);
      await phone.button.click();
      await browserExpect(phone.status).toHaveText("You are not signed in.");
      await phone.recognizesOwner(true);
      await phone.button.click();
      await browserExpect(phone.tab.locator("body")).toHaveText("Private Cake");
    });
  }),
);

it.live("doesn't create a second passkey on a device that has one", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const phone = yield* Effect.promise(() => f.device());
    yield* Effect.promise(async () => {
      await phone.tab.goto(f.registry.startSetup(f.origin).url);
      await phone.button.click();
      await browserExpect(phone.tab.locator("body")).toHaveText("Private Cake");
      await phone.tab.goto(f.registry.startSetup(f.origin).url);
      await phone.button.click();
      await browserExpect(phone.status).toHaveText("This device already has a passkey for Cake.");
      expect(await phone.passkeys()).toHaveLength(1);
      expect(f.registry.describe(f.origin).passkeys).toHaveLength(1);
    });
  }),
);

it.live("signs in from a page that was left open for longer than its challenge lasts", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const phone = yield* Effect.promise(() => f.device());
    yield* Effect.promise(async () => {
      await phone.tab.goto(f.registry.startSetup(f.origin).url);
      await phone.button.click();
      await browserExpect(phone.tab.locator("body")).toHaveText("Private Cake");
      await phone.context.clearCookies();
      await phone.tab.goto(`${f.origin}/auth/login`);
      // The page doesn't know that its challenge is old, as after a phone slept.
      f.clock.now += 11 * 60 * 1000;
      await phone.button.click();
      await browserExpect(phone.status).toHaveText("This took too long. Try again.");
      await phone.button.click();
      await browserExpect(phone.tab.locator("body")).toHaveText("Private Cake");
    });
  }),
);
