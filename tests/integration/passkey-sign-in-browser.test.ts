import { it } from "@effect/vitest";
import { chromium, expect as browserExpect, type Browser } from "@playwright/test";
import { Effect } from "effect";
import { expect } from "vitest";
import { httpsProxy } from "./fixtures/https-proxy";
import { makePasskeyHost } from "./fixtures/passkey-host";

const iPhone =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";

/** A device with its own cookies, and an authenticator like an iPhone's. */
const makeDevice = async (browser: Browser) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, userAgent: iPhone });
  context.setDefaultTimeout(10_000);
  const tab = await context.newPage();
  const problems: string[] = [];
  tab.on("console", (message) => {
    if (/content security policy/i.test(message.text())) problems.push(message.text());
  });
  tab.on("pageerror", (error) => problems.push(error.message));
  const devtools = await context.newCDPSession(tab);
  await devtools.send("WebAuthn.enable");
  const { authenticatorId } = await devtools.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      defaultBackupEligibility: true,
      defaultBackupState: true,
    },
  });
  return {
    context,
    tab,
    problems,
    status: tab.getByRole("status"),
    button: tab.getByRole("button"),
    passkeys: async () =>
      (await devtools.send("WebAuthn.getCredentials", { authenticatorId })).credentials,
    recognizesOwner: (isUserVerified: boolean) =>
      devtools.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified }),
  };
};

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
  return { ...host, requests, device: () => makeDevice(browser) };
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
      await browserExpect(phone.tab.locator("body")).toHaveText("Sign-in required");
      await phone.tab.goto(`${f.origin}/auth/login`);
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
