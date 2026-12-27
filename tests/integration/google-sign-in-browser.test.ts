import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { chromium, expect as browserExpect } from "@playwright/test";
import { Effect } from "effect";
import { expect } from "vitest";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { openNetworkListener } from "../../src/server/NetworkListener";
import { makeGoogleRemoteAccess } from "../../src/services/remote-access/GoogleRemoteAccess";
import { httpsProxy, httpsServer } from "./fixtures/https-proxy";
import { makeNetworkTestBackend } from "./fixtures/network-backend";
import { forgottenSignIns } from "./fixtures/sign-ins";

const clientId = "test.apps.googleusercontent.com";
const encode = (claims: object) => Buffer.from(JSON.stringify(claims)).toString("base64url");
const postForm = `const postForm = (action, fields) => {
  const form = document.createElement("form");
  form.method = "post";
  form.action = action;
  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement("input");
    input.type = "hidden"; input.name = name; input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
};`;
const postingPage = (
  response: ServerResponse,
  referrerPolicy: string,
  action: string,
  fields: Record<string, string>,
) =>
  response.writeHead(200, { "Content-Type": "text/html" }).end(
    `<!doctype html><meta name="referrer" content="${referrerPolicy}"><body><script>${postForm}
postForm(${JSON.stringify(action)}, ${JSON.stringify(fields)});</script>`,
  );

/** The two ways Google's script hands over a sign-in, as its published code did in December 2026:
 * - "redirect", the default for data-ux_mode="redirect": the browser goes to Google, whose
 *   /gsi/transform page has a no-referrer policy and posts the form to Cake.
 * - "fedcm", which Google can turn on: its script posts the form from Cake's own login page.
 */
type SubmitPath = "redirect" | "fedcm";

const setup = Effect.fn("GoogleSignInBrowserTest.setup")(function* () {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-google-browser-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  yield* Effect.promise(async () => {
    await mkdir(join(directory, "assets"));
    await writeFile(join(directory, "index.html"), "<!doctype html><body>Private Cake");
    await cp("src/renderer/public", directory, { recursive: true });
  });
  const callbacks: { origin?: string; site?: string }[] = [];
  const google = {
    path: "redirect" as SubmitPath,
    email: "owner@example.com",
    beforePost: () => {},
  };
  const proxy = yield* Effect.acquireRelease(
    Effect.promise(() =>
      httpsProxy({
        onRequest: ({ method, url, headers }) => {
          if (method !== "POST" || url !== "/auth/google/callback") return;
          const site = headers["sec-fetch-site"];
          callbacks.push({ origin: headers.origin, site: Array.isArray(site) ? site[0] : site });
        },
      }),
    ),
    (value) => Effect.promise(() => value.close()),
  );
  const callback = `${proxy.origin}/auth/google/callback`;
  const attack = { referrerPolicy: "no-referrer", fields: {} as Record<string, string> };
  const sites = yield* Effect.acquireRelease(
    Effect.promise(() =>
      httpsServer((request, response) => {
        const url = new URL(request.url ?? "/", `https://${request.headers.host}`);
        if (url.hostname === "evil.example")
          return postingPage(response, attack.referrerPolicy, callback, attack.fields);
        const credential = (nonce: string) =>
          encode({ sub: "subject", email: google.email, email_verified: true, nonce });
        if (url.pathname === "/gsi/client") {
          const handOver =
            google.path === "redirect"
              ? `location.href = "https://accounts.google.com/gsi/transform?" +
                  new URLSearchParams({ client_id, login_uri, nonce, csrf });`
              : `postForm(login_uri, {
                  credential: btoa(JSON.stringify({ ...${JSON.stringify({ sub: "subject", email: google.email, email_verified: true })}, nonce })),
                  g_csrf_token: csrf,
                });`;
          response.writeHead(200, { "Content-Type": "text/javascript" });
          return response.end(`{
            ${postForm}
            const { client_id, login_uri, nonce } = document.querySelector("#g_id_onload").dataset;
            const button = document.createElement("button");
            button.textContent = "Sign in with Google";
            button.onclick = () => {
              const csrf = crypto.randomUUID();
              document.cookie = "g_csrf_token=" + csrf + "; path=/; secure; samesite=none";
              ${handOver}
            };
            document.querySelector(".g_id_signin").append(button);
          }`);
        }
        if (url.pathname === "/gsi/transform") {
          google.beforePost();
          const value = (name: string) => url.searchParams.get(name) ?? "";
          return postingPage(response, "no-referrer", value("login_uri"), {
            clientId: value("client_id"),
            client_id: value("client_id"),
            credential: credential(value("nonce")),
            select_by: "btn",
            g_csrf_token: value("csrf"),
          });
        }
        response.writeHead(404).end();
      }),
    ),
    (value) => Effect.promise(() => value.close()),
  );
  let time = 1000;
  const auth = makeGoogleRemoteAccess({
    signIns: forgottenSignIns,
    clientId,
    origin: proxy.origin,
    allowedEmails: ["owner@example.com"],
    now: () => time,
    verifyIdentity: async (credential) =>
      JSON.parse(Buffer.from(credential, "base64url").toString("utf8")),
    bindAccount: async () => {},
  });
  const backend = yield* makeNetworkTestBackend();
  const listener = yield* openNetworkListener(
    {
      port: 0,
      bind: "127.0.0.1",
      browserAssetsDirectory: directory,
      allowedHosts: [new URL(proxy.origin).host],
      allowedOrigins: [proxy.origin],
    },
    {
      homeDirectory: directory,
      cakeChat: {
        agentDirectory: directory,
        location: cakeChatLocations.make({ homeDirectory: directory, sessionDirectory: directory }),
      },
    },
    undefined,
    auth,
  ).pipe(Effect.provideContext(backend.context));
  assert.equal(listener.address._tag, "InetAddressV4");
  proxy.route(listener.address.port);
  const browser = yield* Effect.acquireRelease(
    Effect.promise(() =>
      chromium.launch({
        channel: "chromium-headless-shell",
        // Chromium computes every header itself. Nothing reaches the real Google.
        args: [
          `--host-resolver-rules=MAP accounts.google.com 127.0.0.1:${sites.port}, MAP evil.example 127.0.0.1:${sites.port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
        ],
      }),
    ),
    (value) => Effect.promise(() => value.close()),
  );
  const context = yield* Effect.promise(() => browser.newContext({ ignoreHTTPSErrors: true }));
  context.setDefaultTimeout(10_000);
  const tab = yield* Effect.promise(() => context.newPage());
  return {
    origin: proxy.origin,
    tab,
    google,
    attack,
    callbacks,
    advance: (ms: number) => {
      time += ms;
    },
    signIn: async () => {
      await tab.goto(proxy.origin);
      await tab.getByRole("button", { name: "Sign in with Google" }).click();
    },
    signedIn: async () =>
      (await context.cookies()).some((cookie) => cookie.name === "__Host-cake-session"),
  };
});

it.live.each([
  { path: "redirect", site: "cross-site" },
  { path: "fedcm", site: "same-origin" },
] as const)("signs in through Google's $path form post in Chromium", ({ path, site }) =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      f.google.path = path;
      await f.signIn();
      await browserExpect(f.tab.locator("body")).toHaveText("Private Cake");
      expect(f.tab.url()).toBe(`${f.origin}/`);
      expect(f.callbacks).toEqual([{ origin: "null", site }]);
      expect(await f.signedIn()).toBe(true);
    });
  }),
);

it.live("offers the Home Screen app from the sign-in and failure pages", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const blocked: string[] = [];
      f.tab.on("console", (message) => {
        if (/content security policy/i.test(message.text())) blocked.push(message.text());
      });
      const devtools = await f.tab.context().newCDPSession(f.tab);
      const heading = f.tab.getByRole("heading", { level: 1 });
      const installable = async () => {
        const { url, data, errors } = await devtools.send("Page.getAppManifest");
        expect({ url, errors }).toEqual({ url: `${f.origin}/manifest.webmanifest`, errors: [] });
        const { name, display, start_url, scope, icons } = JSON.parse(data ?? "");
        expect({ name, display, start_url, scope }).toEqual({
          name: "Cake",
          display: "standalone",
          start_url: "/",
          scope: "/",
        });
        const sources = [
          "/apple-touch-icon.png",
          ...icons.map((icon: { src: string }) => icon.src),
        ];
        const widths = await f.tab.evaluate(
          (sources) =>
            Promise.all(
              sources.map(async (source) => {
                const image = new Image();
                image.src = source;
                await image.decode();
                return image.naturalWidth;
              }),
            ),
          sources,
        );
        expect(widths).toEqual([180, 192, 512, 512]);
      };
      await f.tab.goto(f.origin);
      await browserExpect(heading).toHaveText("Sign in to Cake");
      await installable();
      f.google.email = "stranger@example.com";
      await f.signIn();
      await browserExpect(heading).toHaveText("This account can’t open Cake");
      await installable();
      expect(blocked).toEqual([]);
      expect(await f.signedIn()).toBe(false);
    });
  }),
);

it.live("explains a denied account, a repeated sign-in and an expired one, and starts again", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const heading = f.tab.getByRole("heading", { level: 1 });
      f.google.email = "stranger@example.com";
      await f.signIn();
      await browserExpect(heading).toHaveText("This account can’t open Cake");
      // Reloading posts the same sign-in again.
      await f.tab.reload();
      await browserExpect(heading).toHaveText("This sign-in has expired");

      await f.tab.getByRole("link", { name: "Try again" }).click();
      f.google.beforePost = () => f.advance(10 * 60 * 1000 + 1);
      await f.tab.getByRole("button", { name: "Sign in with Google" }).click();
      await browserExpect(heading).toHaveText("This sign-in has expired");
      expect(await f.signedIn()).toBe(false);

      await f.tab.getByRole("link", { name: "Try again" }).click();
      f.google.beforePost = () => {};
      f.google.email = "owner@example.com";
      await f.tab.reload();
      await f.tab.getByRole("button", { name: "Sign in with Google" }).click();
      await browserExpect(f.tab.locator("body")).toHaveText("Private Cake");
    });
  }),
);

it.live.each([
  { referrerPolicy: "no-referrer", origin: "null" },
  { referrerPolicy: "origin", origin: "https://evil.example" },
])("refuses another site's post with Origin $origin during a sign-in", (site) =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      // The victim's browser holds a live login cookie. The attacker has a genuine credential for
      // an approved account, but neither the victim's nonce nor the CSRF cookie.
      await f.tab.goto(f.origin);
      f.attack.referrerPolicy = site.referrerPolicy;
      f.attack.fields = {
        credential: encode({
          sub: "subject",
          email: "owner@example.com",
          email_verified: true,
          nonce: "attacker-nonce",
        }),
        g_csrf_token: "guess",
      };
      await f.tab.goto("https://evil.example/");
      await browserExpect(f.tab.getByRole("heading", { level: 1 })).toHaveText(
        "Cake couldn’t verify this sign-in",
      );
      expect(f.callbacks).toEqual([{ origin: site.origin, site: "cross-site" }]);
      expect(await f.signedIn()).toBe(false);
    });
  }),
);
