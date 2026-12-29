import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { cp, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, Queue } from "effect";
import { expect } from "vitest";
import type { GoogleIdentityClaims } from "../../src/services/remote-access/GoogleSignIn";
import type { RemoteAccessOptions } from "../../src/services/remote-access/RemoteAccess";
import { openNetworkListener } from "../../src/server/NetworkListener";
import {
  publishInlineWidget,
  revokeInlineWidget,
} from "../../src/services/widgets/inline-widget-document-registry";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { makeNetworkTestBackend } from "./fixtures/network-backend";
import { rawClient } from "./fixtures/network-client";
import { testRemoteAccess } from "./fixtures/sign-ins";

const origin = "https://laptop.tailnet.ts.net";
const host = new URL(origin).host;
const clientId = "test.apps.googleusercontent.com";
interface Reply {
  status: number;
  body: string;
  type?: string;
  cookies: string[];
  location?: string;
}

const setup = Effect.fn("GoogleRemoteAccessTest.setup")(function* ({
  sessions,
  ...overrides
}: Partial<NonNullable<RemoteAccessOptions["google"]>> &
  Pick<RemoteAccessOptions, "sessions"> = {}) {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-google-access-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  yield* Effect.promise(async () => {
    await mkdir(join(directory, "assets"));
    await writeFile(join(directory, "index.html"), "<!doctype html><title>Private Cake</title>");
    await writeFile(join(directory, "assets", "app.js"), "// private application");
    await cp("src/renderer/public", directory, { recursive: true });
    await writeFile(join(directory, "private.png"), "private image");
  });
  let identity: GoogleIdentityClaims | undefined;
  let time = 1000;
  const bindings = new Map<string, string>();
  const { auth } = yield* testRemoteAccess({
    origin,
    now: () => time,
    ...(sessions ? { sessions } : null),
    google: {
      clientId,
      allowedEmails: ["owner@gmail.com"],
      verifyIdentity: async (credential) => {
        if (credential !== "valid-test-token") throw new Error("Invalid signature");
        return identity;
      },
      bindAccount: async ({ email, subject }) => {
        const previous = bindings.get(email);
        if (previous && previous !== subject) throw new Error("Changed Google subject");
        bindings.set(email, subject);
      },
      ...overrides,
    },
  });
  const backend = yield* makeNetworkTestBackend();
  const listener = yield* openNetworkListener(
    {
      port: 0,
      bind: "127.0.0.1",
      browserAssetsDirectory: directory,
      allowedHosts: [host],
      allowedOrigins: [origin],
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
  const port = listener.address.port;
  const send = (
    path: string,
    options: {
      method?: string;
      cookie?: string;
      origin?: string;
      body?: string;
      host?: string;
      contentType?: string;
      accept?: string;
    } = {},
  ) =>
    Effect.promise(
      () =>
        new Promise<Reply>((resolve, reject) => {
          const request = httpRequest(
            {
              hostname: "127.0.0.1",
              port,
              path,
              method: options.method ?? "GET",
              headers: {
                Host: options.host ?? host,
                ...(options.accept ? { Accept: options.accept } : {}),
                ...(options.origin ? { Origin: options.origin } : {}),
                ...(options.cookie ? { Cookie: options.cookie } : {}),
                ...(options.body
                  ? { "Content-Type": options.contentType ?? "application/x-www-form-urlencoded" }
                  : {}),
              },
            },
            (response) => {
              let body = "";
              response.setEncoding("utf8");
              response.on("data", (data: string) => {
                body += data;
              });
              response.on("end", () =>
                resolve({
                  status: response.statusCode ?? 0,
                  body,
                  type: response.headers["content-type"],
                  cookies: response.headers["set-cookie"] ?? [],
                  location: response.headers.location,
                }),
              );
            },
          );
          request.on("error", reject);
          request.end(options.body);
        }),
    );
  const begin = Effect.fn("GoogleRemoteAccessTest.begin")(function* (path = "/auth/login") {
    const login = yield* send(path);
    expect(login.status).toBe(200);
    const nonce = /data-nonce="([a-zA-Z0-9_-]+)"/.exec(login.body)?.[1];
    assert.ok(nonce);
    const state = login.cookies.find((value) => value.startsWith("__Host-cake-login="));
    return { nonce, cookie: `${state?.split(";")[0]}; g_csrf_token=csrf-test` };
  });
  // Google's page posts with Origin:null; google-sign-in-browser.test.ts proves that in Chromium.
  const complete = (
    flow: { nonce: string; cookie: string },
    claims = {},
    extras: { cookie?: string; credential?: string; csrf?: string; origin?: string } = {},
  ) => {
    identity = {
      sub: "google-subject-1",
      email: "owner@gmail.com",
      email_verified: true,
      nonce: flow.nonce,
      ...claims,
    };
    return send("/auth/google/callback", {
      method: "POST",
      origin: extras.origin ?? "null",
      cookie: extras.cookie ?? flow.cookie,
      body: new URLSearchParams({
        credential: extras.credential ?? "valid-test-token",
        g_csrf_token: extras.csrf ?? "csrf-test",
      }).toString(),
    });
  };
  const signIn = Effect.fn("GoogleRemoteAccessTest.signIn")(function* () {
    const flow = yield* begin();
    const response = yield* complete(flow);
    expect(response.status).toBe(303);
    const session = response.cookies.find((value) => value.startsWith("__Host-cake-session="));
    assert.ok(session);
    expect(session).toContain("HttpOnly; Secure; SameSite=Lax");
    return session.split(";")[0]!;
  });
  return {
    auth,
    listener,
    send,
    begin,
    complete,
    signIn,
    bindings,
    port,
    advance: (ms: number) => {
      time += ms;
    },
  };
});

it.live(
  "gates application assets, resource routes and upgrades; allows approved sign-in and immediately revokes open sockets",
  () =>
    Effect.gen(function* () {
      const f = yield* setup();
      expect(f.listener.editorPort).toBeUndefined();
      const digest = "e".repeat(64);
      const savedWidget = `/widget-assets/output/${digest}`;
      const widget = yield* Effect.acquireRelease(
        Effect.sync(() =>
          publishInlineWidget({
            token: crypto.randomUUID(),
            document: "opened widget",
            assets: [
              { path: "assets/0/font.woff2", contentType: "font/woff2", data: Buffer.from("font") },
            ],
            output: { digest, document: Buffer.from("saved widget") },
          }),
        ),
        ({ token }) => Effect.sync(() => revokeInlineWidget(token)),
      );
      expect((yield* f.send("/")).location).toBe("/auth/login");
      for (const path of [
        "/assets/app.js",
        "/widget-assets/document/secret",
        `/widget-assets/frame/${widget.token}`,
        savedWidget,
        `${savedWidget}/assets/0/font.woff2`,
        "/rpc",
        "/preview/lease/",
        "/editor/lease/",
      ])
        expect((yield* f.send(path)).status).toBe(401);
      expect(
        yield* rawClient(`ws://127.0.0.1:${f.port}/rpc`, { origin, headers: { Host: host } }).pipe(
          Effect.flip,
        ),
      ).toBeInstanceOf(Error);
      const cookie = yield* f.signIn();
      expect((yield* f.send("/", { cookie })).body).toContain("Private Cake");
      expect((yield* f.send("/assets/app.js", { cookie })).status).toBe(200);
      expect((yield* f.send(savedWidget, { cookie })).body).toBe("saved widget");
      expect((yield* f.send("/editor/lease/", { cookie })).status).toBe(403);
      expect((yield* f.send("/preview/lease/", { cookie })).status).toBe(403);
      expect((yield* f.send("/", { cookie, origin: "https://evil.example" })).status).toBe(403);
      expect((yield* f.send("/", { cookie, host: "127.0.0.1" })).status).toBe(403);
      const socket = yield* rawClient(`ws://127.0.0.1:${f.port}/rpc`, {
        origin,
        headers: { Host: host, Cookie: cookie },
      });
      f.auth.setAllowedEmails([]);
      yield* Queue.take(socket.closed);
      expect((yield* f.send("/assets/app.js", { cookie })).status).toBe(401);
      f.auth.setAllowedEmails(["owner@gmail.com"]);
      expect((yield* f.send("/assets/app.js", { cookie })).status).toBe(401);
    }),
);

it.live("keeps a sign-in across the restart that updates Cake, until it expires", () =>
  Effect.gen(function* () {
    const before = yield* setup();
    const cookie = yield* before.signIn();
    const sessions = before.auth.sessions();
    // What is handed over can't be used as a cookie.
    expect(JSON.stringify(sessions)).not.toContain(cookie.split("=")[1]);
    const after = yield* setup({ sessions });
    expect((yield* after.send("/", { cookie })).body).toContain("Private Cake");
    expect((yield* after.send("/assets/app.js")).status).toBe(401);
    after.advance(7 * 24 * 60 * 60 * 1000);
    expect((yield* after.send("/assets/app.js", { cookie })).status).toBe(401);
    const removed = yield* setup({ sessions, allowedEmails: ["other@gmail.com"] });
    expect((yield* removed.send("/assets/app.js", { cookie })).status).toBe(401);
  }),
);

it.live("comes back to the page that was asked for, and only to a page of this app", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const page = "/session/abc-1?panel=to-dos";
    const login = `/auth/login?return=${encodeURIComponent(page)}`;
    expect(yield* f.send(page)).toMatchObject({ status: 401, location: undefined });
    expect(yield* f.send(page, { accept: "text/html" })).toMatchObject({
      status: 303,
      location: login,
    });
    expect((yield* f.send("/elsewhere", { accept: "text/html" })).location).toBe("/auth/login");
    expect(yield* f.complete(yield* f.begin(login))).toMatchObject({ status: 303, location: page });
    for (const target of [
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "/auth/logout",
      "/assets/app.js",
      "/session/abc\r\nSet-Cookie: a=b",
      "%",
    ])
      for (const query of [target, encodeURIComponent(target)]) {
        if (/[\r\n\\]/.test(query)) continue;
        const flow = yield* f.begin(`/auth/login?return=${query}`);
        expect([query, (yield* f.complete(flow)).location]).toEqual([query, "/"]);
      }
    const cookie = yield* f.signIn();
    expect((yield* f.send(page, { cookie })).body).toContain("Private Cake");
  }),
);

it.live("serves only the Home Screen manifest and icons without a session", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    for (const [path, type] of [
      ["/manifest.webmanifest", "application/manifest+json"],
      ["/apple-touch-icon.png", "image/png"],
      ["/icon-192.png", "image/png"],
      ["/icon-512.png", "image/png"],
      ["/icon-maskable-512.png", "image/png"],
    ] as const) {
      const reply = yield* f.send(path);
      expect([path, reply.status, reply.type]).toEqual([path, 200, type]);
      expect(reply.cookies).toEqual([]);
      expect((yield* f.send(path, { method: "HEAD" })).status).toBe(200);
      expect((yield* f.send(path, { method: "POST" })).status).toBe(401);
      for (const near of [`${path}?next=/`, `${path}/`, `/assets/..${path}`, `/${path}`])
        expect([near, (yield* f.send(near)).status]).toEqual([near, 401]);
      expect((yield* f.send(path, { host: "evil.example" })).status).toBe(403);
      expect((yield* f.send(path, { origin: "https://evil.example" })).status).toBe(403);
    }
    for (const path of [
      "/assets/app.js",
      "/index.html",
      "/private.png",
      "/ROUNDS-LICENSE.txt",
      "/auth/session",
    ])
      expect([path, (yield* f.send(path)).status]).toEqual([path, 401]);
    const cookie = yield* f.signIn();
    expect((yield* f.send("/private.png", { cookie })).status).toBe(404);
  }),
);

it.live(
  "denies unapproved, unverified, forged, mismatched-nonce and mismatched-subject identities without granting a Cake session",
  () =>
    Effect.gen(function* () {
      const f = yield* setup();
      for (const claims of [
        { email: "other@gmail.com" },
        { email_verified: false },
        { nonce: "wrong" },
        { sub: "" },
      ]) {
        const result = yield* f.complete(yield* f.begin(), claims);
        expect(result.status).toBe(403);
        expect(result.cookies.some((value) => value.startsWith("__Host-cake-session="))).toBe(
          false,
        );
      }
      expect((yield* f.complete(yield* f.begin(), {}, { credential: "forged-token" })).status).toBe(
        403,
      );
      const cookie = yield* f.signIn();
      expect(f.bindings.get("owner@gmail.com")).toBe("google-subject-1");
      expect((yield* f.complete(yield* f.begin(), { sub: "different-account" })).status).toBe(403);
      expect((yield* f.send("/assets/app.js", { cookie })).status).toBe(200);
    }),
);

it.live(
  "requires browser-bound single-use login state and Google's CSRF token; expires flows and sessions and supports logout",
  () =>
    Effect.gen(function* () {
      const f = yield* setup();
      expect(
        (yield* f.complete(yield* f.begin(), {}, { cookie: "g_csrf_token=csrf-test" })).status,
      ).toBe(403);
      expect((yield* f.complete(yield* f.begin(), {}, { csrf: "wrong" })).status).toBe(403);
      const flow = yield* f.begin();
      expect((yield* f.complete(flow)).status).toBe(303);
      expect((yield* f.complete(flow)).status).toBe(403);
      const expired = yield* f.begin();
      f.advance(10 * 60 * 1000 + 1);
      expect((yield* f.complete(expired)).status).toBe(403);
      const cookie = yield* f.signIn();
      const socket = yield* rawClient(`ws://127.0.0.1:${f.port}/rpc`, {
        origin,
        headers: { Host: host, Cookie: cookie },
      });
      expect(
        (yield* f.send("/auth/logout", { method: "POST", cookie, origin: "https://evil.example" }))
          .status,
      ).toBe(403);
      expect((yield* f.send("/auth/logout", { method: "POST", cookie, origin })).status).toBe(303);
      yield* Queue.take(socket.closed);
      expect((yield* f.send("/assets/app.js", { cookie })).status).toBe(401);
      const timed = yield* f.signIn();
      f.advance(7 * 24 * 60 * 60 * 1000 + 1);
      expect((yield* f.send("/assets/app.js", { cookie: timed })).status).toBe(401);
    }),
);

it.live("names the account for the page without its address, until it signs out", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    f.auth.setAllowedEmails(["owner@gmail.com", "guest@gmail.com"]);
    const accountOf = Effect.fn("GoogleRemoteAccessTest.accountOf")(function* (email: string) {
      const { cookies } = yield* f.complete(yield* f.begin(), {
        email,
        sub: email.toLowerCase(),
      });
      const account = cookies.find((value) => value.startsWith("__Host-cake-account="));
      assert.ok(account);
      expect(account).not.toContain("HttpOnly");
      expect(account).not.toContain(email.split("@")[0]);
      return account;
    });
    const owner = yield* accountOf("owner@gmail.com");
    expect(yield* accountOf("Owner@gmail.com")).toBe(owner);
    expect(yield* accountOf("guest@gmail.com")).not.toBe(owner);
    // It proves nothing: only the session cookie opens Cake.
    expect((yield* f.send("/assets/app.js", { cookie: owner.split(";")[0]! })).status).toBe(401);
    const { cookies } = yield* f.send("/auth/logout", { method: "POST", origin });
    expect(cookies).toContain("__Host-cake-account=; Path=/; Secure; SameSite=Lax; Max-Age=0");
  }),
);

it.live("keeps the owner's pending sign-in however many visitors open the page", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const session = yield* f.signIn();
    const pending = yield* f.begin();
    yield* Effect.forEach(Array.from({ length: 2_000 }), () => f.send("/auth/login"), {
      concurrency: 50,
      discard: true,
    });
    expect((yield* f.complete(pending)).status).toBe(303);
    expect((yield* f.send("/assets/app.js", { cookie: session })).status).toBe(200);
  }),
);

it.live("takes Google's answer once, also when the same one arrives twice at the same time", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const flow = yield* f.begin();
    const replies = yield* Effect.all(
      Array.from({ length: 6 }, () => f.complete(flow)),
      { concurrency: "unbounded" },
    );
    expect(replies.map(({ status }) => status).sort()).toEqual([303, 403, 403, 403, 403, 403]);
    // A nonce that Cake never signed, even if Google's token repeats it.
    for (const nonce of ["guess", "A".repeat(72), `${flow.nonce}A`])
      expect(
        (yield* f.complete({
          nonce,
          cookie: `__Host-cake-login=${nonce}.Lw; g_csrf_token=csrf-test`,
        })).status,
      ).toBe(403);
    // The page to return to comes from the visitor's own cookie, and stays in this app.
    const away = yield* f.begin();
    const page = Buffer.from("https://evil.example").toString("base64url");
    expect(
      yield* f.complete(
        away,
        {},
        {
          cookie: `__Host-cake-login=${away.nonce}.${page}; g_csrf_token=csrf-test`,
        },
      ),
    ).toMatchObject({ status: 303, location: "/" });
  }),
);

it.live(
  "fails closed when durable account binding fails and does not return verifier details",
  () =>
    Effect.gen(function* () {
      const f = yield* setup({
        bindAccount: async () => {
          throw new Error("disk is unavailable; private-details");
        },
      });
      const reply = yield* f.complete(yield* f.begin());
      expect(reply.status).toBe(403);
      expect(reply.body).not.toContain("private-details");
      expect(reply.cookies.some((value) => value.startsWith("__Host-cake-session="))).toBe(false);
    }),
);

it.live(
  "refuses forged, missing, mismatched and replayed callbacks whatever Origin they carry",
  () =>
    Effect.gen(function* () {
      const f = yield* setup();
      for (const callbackOrigin of ["null", "https://accounts.google.com", origin]) {
        const refused = Effect.fn(function* (heading: string, reply: Effect.Effect<Reply>) {
          const { status, body, cookies } = yield* reply;
          expect(status).toBe(403);
          expect(body).toContain(`<h1>${heading}</h1>`);
          expect(body).toContain('href="/auth/login">Try again</a>');
          for (const secret of ["gmail.com", host, "127.0.0.1", clientId])
            expect(body).not.toContain(secret);
          expect(cookies.some((value) => value.startsWith("__Host-cake-session="))).toBe(false);
        });
        const from = { origin: callbackOrigin };
        const unverified = "Cake couldn’t verify this sign-in";
        const expired = "This sign-in has expired";
        yield* refused(
          unverified,
          f.complete(yield* f.begin(), {}, { ...from, credential: "forged-token" }),
        );
        yield* refused(unverified, f.complete(yield* f.begin(), {}, { ...from, csrf: "wrong" }));
        yield* refused(unverified, f.complete(yield* f.begin(), { nonce: "other-browser" }, from));
        yield* refused(
          "This account can’t open Cake",
          f.complete(yield* f.begin(), { email: "other@gmail.com" }, from),
        );
        yield* refused(
          expired,
          f.complete(yield* f.begin(), {}, { ...from, cookie: "g_csrf_token=csrf-test" }),
        );
        yield* refused(
          expired,
          f.send("/auth/google/callback", { method: "POST", origin: callbackOrigin }),
        );
        const used = yield* f.begin();
        expect((yield* f.complete(used, {}, from)).status).toBe(303);
        yield* refused(expired, f.complete(used, {}, from));
      }
    }),
);

it.live("accepts Origin:null only for POST on the exact Google callback and exact Host", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const cookie = yield* f.signIn();
    for (const [method, path] of [
      ["GET", "/"],
      ["GET", "/auth/login"],
      ["GET", "/auth/google/callback"],
      ["PUT", "/auth/google/callback"],
      ["POST", "/auth/google/callback/"],
      ["POST", "/auth/google/callback?next=/"],
      ["POST", "/auth/logout"],
      ["POST", "/rpc"],
    ] as const) {
      const reply = yield* f.send(path, { method, cookie, origin: "null" });
      expect([method, path, reply.status, reply.body]).toEqual([
        method,
        path,
        403,
        "Unexpected Origin",
      ]);
    }
    expect(
      yield* rawClient(`ws://127.0.0.1:${f.port}/rpc`, {
        origin: "null",
        headers: { Host: host, Cookie: cookie },
      }).pipe(Effect.flip),
    ).toBeInstanceOf(Error);
    expect(
      (yield* f.send("/auth/google/callback", {
        method: "POST",
        origin: "null",
        host: "evil.example",
      })).body,
    ).toBe("Unexpected Host");
    // Another site's request leaves a sign-in in progress untouched.
    const flow = yield* f.begin();
    const crossSite = yield* f.complete(flow, {}, { origin: "https://evil.example" });
    expect(crossSite.status).toBe(403);
    expect(crossSite.body).toContain("Cake couldn’t verify this sign-in");
    expect((yield* f.complete(flow)).status).toBe(303);
  }),
);
