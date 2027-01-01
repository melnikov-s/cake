import assert from "node:assert/strict";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { createHash } from "node:crypto";
import { Effect, Fiber, Option, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";
import {
  DesktopSharingHandoff,
  type DesktopSharingRequest,
} from "../../src/contracts/desktop/desktop-sharing-data";
import { BackendRpc } from "../../src/ipc/protocol/BackendRpc";
import { CakeRpc } from "../../src/ipc/protocol/CakeRpc";
import { DesktopSharing } from "../../src/services/electron/DesktopSharing";
import { publishLinkedFile } from "../../src/services/filesystem/linked-files";
import { iPhone, mac, signedInSharing } from "./fixtures/signed-in-sharing";
import { makeSoftwarePasskey, type SoftwarePasskey } from "./fixtures/software-passkey";

const origin = "https://laptop.tailnet.ts.net";
const first = <A, E>(stream: Stream.Stream<A, E>) =>
  stream.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
type Sharing = DesktopSharing["Service"];
const passkeysOf = (sharing: Sharing) => first(sharing.observePasskeys());
const browsersOf = (sharing: Sharing) => first(sharing.observeSignedInBrowsers(undefined));
const codeOf = (sharing: Sharing) =>
  sharing.startPasskeySetup().pipe(Effect.map(({ url }) => new URL(url).hash.slice(1)));
const passkeyFile = "remote-access-passkeys.json";

/** Sharing with its real listener and files. Without Google unless a test turns it on. */
const setup = Effect.fn("PasskeySharingTest.setup")(function* () {
  const f = yield* signedInSharing({ origin });
  const { google: _google, ownerConfirmed: _confirmed, ...input } = f.input;
  /** One browser with its cookies. */
  const browser = (userAgent = iPhone) => {
    const cookies = new Map<string, string>();
    const header = () => [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const send = Effect.fn(function* (path: string, body?: unknown) {
      const reply = yield* f.send(
        path,
        {
          Cookie: header(),
          "User-Agent": userAgent,
          ...(body === undefined ? null : { Origin: origin, "Content-Type": "application/json" }),
        },
        body === undefined ? undefined : JSON.stringify(body),
      );
      for (const cookie of reply.cookies) {
        const [name = "", value = ""] = cookie.split(";")[0]!.split("=");
        cookies.set(name, value);
      }
      return reply;
    });
    const challengeFrom = (path: string, body: unknown) =>
      send(path, body).pipe(Effect.map((reply) => String(JSON.parse(reply.body).challenge)));
    return {
      send,
      challengeFrom,
      session: () => `__Host-cake-session=${cookies.get("__Host-cake-session")}`,
      create: Effect.fn(function* (code: string, passkey: SoftwarePasskey) {
        const challenge = yield* challengeFrom("/auth/passkey/setup", { code });
        return yield* send("/auth/passkey/create", { code, credential: passkey.create(challenge) });
      }),
      signIn: Effect.fn(function* (passkey: SoftwarePasskey) {
        const challenge = yield* challengeFrom("/auth/passkey/options", {});
        return yield* send("/auth/passkey/sign-in", { credential: passkey.get(challenge) });
      }),
      signedIn: () => send("/auth/session").pipe(Effect.map(({ status }) => status === 204)),
    };
  };
  const addDevice = Effect.fn(function* (sharing: Sharing, userAgent?: string) {
    const passkey = makeSoftwarePasskey(origin);
    const device = browser(userAgent);
    expect((yield* device.create(yield* codeOf(sharing), passkey)).status).toBe(200);
    return { passkey, device };
  });
  return {
    ...f,
    input: input satisfies DesktopSharingRequest,
    google: f.input,
    browser,
    addDevice,
  };
});

it.live(
  "ordinary passkey-only restart rejects the old cookie and keeps the same enrolled key",
  () =>
    Effect.gen(function* () {
      const f = yield* setup();
      const original = yield* f.start();
      yield* original.sharing.configure(f.input);
      const { passkey, device } = yield* f.addDevice(original.sharing);
      expect(yield* device.signedIn()).toBe(true);
      yield* original.quit();
      const fresh = yield* f.start();
      yield* fresh.sharing.resume();
      expect(yield* device.signedIn()).toBe(false);
      expect((yield* device.signIn(passkey)).status).toBe(200);
      expect(yield* device.signedIn()).toBe(true);
    }),
);

it.live(
  "pre-passkey HTTPS approval without Google remains offline with an explanation on restart and update",
  () =>
    Effect.gen(function* () {
      const f = yield* setup();
      const original = yield* f.start();
      yield* original.sharing.configure(f.input);
      const handoff = original.sharing.handoff();
      assert.ok(handoff);
      yield* original.quit();
      const path = join(f.userData, "desktop-sharing.json");
      const saved = JSON.parse(yield* Effect.promise(() => readFile(path, "utf8")));
      saved.fingerprint = createHash("sha256")
        .update(JSON.stringify([handoff.onlineId, false, saved.preferences]))
        .digest("hex");
      yield* Effect.promise(() => writeFile(path, JSON.stringify(saved)));
      for (const update of [undefined, handoff]) {
        const fresh = yield* f.start();
        yield* fresh.sharing.resume(update);
        expect(yield* first(fresh.sharing.changes())).toMatchObject({
          status: "failed",
          error: expect.stringContaining("sign-in requirements changed"),
        });
        expect(fresh.sharing.handoff()).toBeUndefined();
        yield* fresh.quit();
      }
    }),
);

for (const legacy of [true, false])
  it.effect("passkey-only occupied port retry and cancellation, legacy = " + legacy, () =>
    Effect.gen(function* () {
      const f = yield* setup();
      const original = yield* f.start();
      yield* original.sharing.configure(f.input);
      const { device, passkey } = yield* f.addDevice(original.sharing);
      const retry = Effect.fnUntraced(function* (current: Sharing) {
        const handoff = current.handoff();
        assert.ok(handoff);
        if (legacy) {
          yield* Effect.promise(() => rm(join(f.userData, "desktop-sharing-online")));
          yield* Effect.promise(() =>
            writeFile(
              join(f.userData, "desktop-sharing.json"),
              JSON.stringify({ version: 1, preferences: f.input }),
            ),
          );
        }
        const fresh = yield* f.start();
        const fiber = yield* fresh.sharing
          .resume(legacy ? { port: f.port, sessions: handoff.sessions } : undefined)
          .pipe(Effect.forkScoped);
        expect(
          yield* first(fresh.sharing.changes().pipe(Stream.filter((s) => s.status === "failed"))),
        ).toMatchObject({ restorePending: true, error: expect.stringContaining("Retrying") });
        return { ...fresh, fiber };
      });
      const next = yield* retry(original.sharing);
      yield* original.quit();
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(next.fiber);
      expect(yield* device.signedIn()).toBe(legacy);
      expect((yield* f.browser().signIn(passkey)).status).toBe(200);
      const cancelled = yield* retry(next.sharing);
      yield* next.quit();
      yield* cancelled.sharing.configure({ ...f.input, enabled: false });
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(cancelled.fiber);
      expect(cancelled.sharing.handoff()).toBeUndefined();
      yield* cancelled.quit();
      const last = yield* f.start();
      yield* last.sharing.resume();
      expect(yield* first(last.sharing.changes())).toMatchObject({ status: "disabled" });
    }),
  );

it.effect(
  "the desktop can revoke one disconnected passkey browser during a retry, including on rollback",
  () =>
    Effect.gen(function* () {
      const f = yield* setup();
      const before = yield* f.start();
      yield* before.sharing.configure(f.input);
      const phone = yield* f.addDevice(before.sharing);
      const laptop = yield* f.addDevice(before.sharing, mac);
      const handoff = before.sharing.handoff();
      assert.ok(handoff);
      const next = yield* f.start();
      const retry = yield* next.sharing.resume(handoff).pipe(Effect.forkScoped);
      yield* first(next.sharing.changes().pipe(Stream.filter((s) => s.restorePending === true)));
      yield* before.quit();
      const waiting = yield* browsersOf(next.sharing);
      expect(waiting.browsers).toHaveLength(2);
      const browser = waiting.browsers.find((b) => b.account === "iPhone");
      assert.ok(browser);
      expect(browser).toMatchObject({ passkey: true, connected: false, current: false });
      expect(waiting.history.some((entry) => entry._tag === "SignedIn" && entry.ended)).toBe(false);
      yield* next.sharing.signOut({ browserId: browser.id, stopNewSignIns: false });
      const after = yield* browsersOf(next.sharing);
      expect(after.browsers).toHaveLength(1);
      expect(after.history).toContainEqual(
        expect.objectContaining({
          id: browser.id,
          ended: expect.objectContaining({ reason: "signed-out" }),
        }),
      );
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(retry);
      expect(yield* phone.device.signedIn()).toBe(false);
      expect(yield* laptop.device.signedIn()).toBe(true);
      yield* next.quit();
      const rollback = yield* f.start();
      yield* rollback.sharing.resume(handoff);
      expect(yield* phone.device.signedIn()).toBe(false);
      expect(yield* laptop.device.signedIn()).toBe(true);
    }),
);

it.live("adds a device, signs in with its passkey, and lists both without Google", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const { sharing } = yield* f.start();
    expect((yield* sharing.startPasskeySetup().pipe(Effect.flip)).message).toMatch(/Turn on/);
    yield* sharing.configure(f.input);
    const { passkey, device } = yield* f.addDevice(sharing);
    expect(yield* device.signedIn()).toBe(true);
    expect(yield* passkeysOf(sharing)).toMatchObject({
      passkeys: [{ name: "iPhone", origin, works: true }],
      unreadable: false,
    });

    const laptop = f.browser(mac);
    expect((yield* laptop.signIn(passkey)).status).toBe(200);
    const { client } = yield* f.connect(laptop.session());
    const list = yield* first(client["signedInBrowsers.observe"]());
    const signIn = { account: "iPhone", passkey: true };
    expect(list?.browsers).toMatchObject(
      expect.arrayContaining([
        expect.objectContaining({ ...signIn, device: "Chrome on Mac", current: true }),
        expect.objectContaining({ ...signIn, device: "Safari on iPhone", current: false }),
      ]),
    );
    expect(list?.history).toHaveLength(2);

    // The list follows a new name. The history keeps the one from then.
    const [{ id } = { id: "" }] = (yield* passkeysOf(sharing)).passkeys;
    yield* sharing.renamePasskey({ id, name: "Work phone" });
    const renamed = yield* browsersOf(sharing);
    expect(new Set(renamed.browsers.map(({ account }) => account))).toEqual(
      new Set(["Work phone"]),
    );
  }),
);

it.live("removing a passkey closes the connections of its browsers, and of no others", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const { sharing } = yield* f.start();
    yield* sharing.configure({ ...f.google, enabled: true });
    const lost = yield* f.addDevice(sharing);
    const kept = yield* f.addDevice(sharing, mac);
    const google = yield* f.signIn(mac);
    const second = f.browser(mac);
    yield* second.signIn(lost.passkey);
    const closing = yield* Effect.forEach([lost.device, second], (device) =>
      f.socket(device.session()),
    );
    const staying = yield* Effect.forEach([kept.device.session(), google], (cookie) =>
      f.socket(cookie),
    );
    const { passkeys } = yield* passkeysOf(sharing);
    // An answer that was already on its way loses too.
    const late = f.browser();
    const challenge = yield* late.challengeFrom("/auth/passkey/options", {});
    yield* sharing.removePasskey({ id: passkeys.find(({ name }) => name === "iPhone")!.id });
    for (const { ws } of closing)
      yield* Effect.promise(() => vi.waitFor(() => expect(ws.readyState).toBe(ws.CLOSED)));
    for (const device of [lost.device, second]) expect(yield* device.signedIn()).toBe(false);
    expect(
      (yield* late.send("/auth/passkey/sign-in", { credential: lost.passkey.get(challenge) }))
        .status,
    ).toBe(403);
    expect((yield* late.signIn(lost.passkey)).status).toBe(403);

    for (const { ws } of staying) expect(ws.readyState).toBe(ws.OPEN);
    expect(yield* kept.device.signedIn()).toBe(true);
    expect(yield* f.status(google)).toBe(204);
    const { browsers, history } = yield* browsersOf(sharing);
    expect(browsers.map(({ account }) => account).sort()).toEqual(["Mac", "owner@gmail.com"]);
    const ended = history.flatMap((record) =>
      record._tag === "SignedIn" && record.ended ? [[record.account, record.ended.reason]] : [],
    );
    expect(ended).toEqual([
      ["iPhone", "account-removed"],
      ["iPhone", "account-removed"],
    ]);
  }),
);

it.live("stopping new sign-ins stops passkeys and cancels a waiting code", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const { sharing } = yield* f.start();
    yield* sharing.configure(f.input);
    const { passkey, device } = yield* f.addDevice(sharing);
    const code = yield* codeOf(sharing);
    // A signed-in browser can do this, but not undo it.
    const { client } = yield* f.connect(device.session());
    const { browsers } = yield* browsersOf(sharing);
    yield* client["signedInBrowsers.signOut"]({ browserId: "none", stopNewSignIns: true });
    expect(browsers).toHaveLength(1);
    expect((yield* passkeysOf(sharing)).setupExpires).toBeUndefined();
    expect((yield* f.browser().send("/auth/passkey/setup", { code })).status).toBe(403);
    expect((yield* sharing.startPasskeySetup().pipe(Effect.flip)).message).toMatch(/stopped/);

    const later = f.browser(mac);
    const refused = yield* later.signIn(passkey);
    expect(refused).toMatchObject({ status: 403, body: expect.stringContaining("stopped") });
    expect(yield* later.signedIn()).toBe(false);
    expect((yield* browsersOf(sharing)).history[0]).toMatchObject({
      _tag: "Refused",
      account: "iPhone",
      passkey: true,
      reason: "stopped",
    });
    expect(yield* device.signedIn()).toBe(true);
    yield* sharing.allowNewSignIns();
    expect((yield* later.signIn(passkey)).status).toBe(200);
  }),
);

it.live("a code dies with sharing, and works at no time after it expired", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const { sharing } = yield* f.start();
    yield* sharing.configure(f.input);
    const code = yield* codeOf(sharing);
    // test-time: process — Check a live server's setup code is still valid when received over the network.
    expect((yield* passkeysOf(sharing)).setupExpires).toBeGreaterThan(Date.now());
    yield* sharing.configure({ ...f.input, enabled: false });
    expect((yield* passkeysOf(sharing)).setupExpires).toBeUndefined();
    yield* sharing.configure(f.input);
    expect((yield* f.browser().send("/auth/passkey/setup", { code })).status).toBe(403);
    yield* codeOf(sharing);
    yield* sharing.cancelPasskeySetup();
    expect((yield* passkeysOf(sharing)).setupExpires).toBeUndefined();
  }),
);

it.live("no browser and no agent can add, rename or remove a passkey", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const { sharing } = yield* f.start();
    yield* sharing.configure(f.input);
    const { device } = yield* f.addDevice(sharing);
    const [passkey] = (yield* passkeysOf(sharing)).passkeys;
    const ownerOnly = [...CakeRpc.requests.keys()].filter((name) => /passkey/i.test(name));
    expect(ownerOnly).toHaveLength(5);
    // The commands exist only for the desktop app's own windows.
    const { ws } = yield* f.socket(device.session());
    const replies: string[] = [];
    ws.on("message", (data) => replies.push(String(data)));
    for (const [index, tag] of ownerOnly.entries()) {
      expect([...BackendRpc.requests.keys()]).not.toContain(tag);
      ws.send(
        JSON.stringify({
          _tag: "Request",
          id: String(index + 1),
          tag,
          payload: { id: passkey!.id, name: "Mine" },
          headers: [],
        }),
      );
    }
    ws.send(JSON.stringify({ _tag: "Ping" }));
    yield* Effect.promise(() =>
      vi.waitFor(() => expect(replies.some((reply) => reply.includes("Pong"))).toBe(true)),
    );
    expect(replies.join()).not.toContain("/auth/setup");
    expect(replies.join()).not.toContain('"_tag":"Success"');
    // Neither can it by being signed in on the pages.
    expect((yield* device.send("/auth/passkey/setup", { code: "" })).status).toBe(403);
    expect(yield* passkeysOf(sharing)).toEqual({ passkeys: [passkey], unreadable: false });
  }),
);

it.live("never writes the setup code or a session to the log or the disk", () =>
  Effect.gen(function* () {
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...values) => {
        logged.push(values.map(String).join(" "));
      }),
    );
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const spy of spies) spy.mockRestore();
      }),
    );
    const f = yield* setup();
    const { sharing } = yield* f.start();
    yield* sharing.configure(f.input);
    const code = yield* codeOf(sharing);
    const phone = f.browser();
    yield* phone.create(code, makeSoftwarePasskey(origin));
    yield* f.socket(phone.session());
    // The history is saved in the background.
    const history = join(f.userData, "remote-access-sign-ins.json");
    yield* Effect.promise(() =>
      vi.waitFor(async () => expect(await readFile(history, "utf8")).toContain("iPhone")),
    );
    const files = yield* Effect.forEach(
      [passkeyFile, "remote-access-sign-ins.json", "desktop-sharing.json"],
      (name) => Effect.promise(() => readFile(join(f.userData, name), "utf8")),
      { concurrency: 3 },
    );
    yield* Effect.promise(() =>
      vi.waitFor(() => expect(logged.join()).toContain("Browser connected")),
    );
    for (const secret of [code, phone.session().split("=")[1]!])
      for (const text of [...files, ...logged]) expect(text).not.toContain(secret);
  }),
);

it.live("keeps a passkey's browser through an update, unless the passkey was removed", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const before = yield* f.start();
    yield* before.sharing.configure(f.input);
    const phone = yield* f.addDevice(before.sharing);
    const laptop = yield* f.addDevice(before.sharing, mac);
    const handed: unknown = JSON.parse(JSON.stringify(before.sharing.handoff()));
    const handoff = Schema.decodeUnknownSync(DesktopSharingHandoff)(handed);
    yield* before.quit();

    const failing = yield* f.start();
    yield* failing.sharing.resume(handoff);
    expect(yield* phone.device.signedIn()).toBe(true);
    const { passkeys } = yield* passkeysOf(failing.sharing);
    yield* failing.sharing.removePasskey({
      id: passkeys.find(({ name }) => name === "iPhone")!.id,
    });
    yield* failing.quit();

    // The launcher starts the previous build with what that one handed over.
    const { sharing } = yield* f.start();
    yield* sharing.resume(handoff);
    expect(yield* phone.device.signedIn()).toBe(false);
    expect((yield* f.browser().signIn(phone.passkey)).status).toBe(403);
    expect(yield* laptop.device.signedIn()).toBe(true);
    expect((yield* f.browser().signIn(laptop.passkey)).status).toBe(200);
  }),
);

it.live("a passkey file that can't be read signs nobody in, also not from before the update", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const before = yield* f.start();
    yield* before.sharing.configure(f.input);
    const { passkey, device } = yield* f.addDevice(before.sharing);
    const handoff = before.sharing.handoff();
    assert.ok(handoff);
    yield* before.quit();
    yield* Effect.promise(() => writeFile(join(f.userData, passkeyFile), "{"));
    const { sharing } = yield* f.start();
    yield* sharing.resume(handoff);
    expect(yield* passkeysOf(sharing)).toEqual({ passkeys: [], unreadable: true });
    expect(yield* device.signedIn()).toBe(false);
    expect((yield* device.signIn(passkey)).status).toBe(403);
    expect((yield* device.send("/")).status).toBe(303);
  }),
);

it.effect(
  "nobody stays signed in through a retrying update when it can't read who was signed out",
  () =>
    Effect.gen(function* () {
      const f = yield* setup();
      const before = yield* f.start();
      yield* before.sharing.configure({ ...f.google, enabled: true });
      const { passkey, device } = yield* f.addDevice(before.sharing);
      const google = yield* f.signIn(mac);
      const handoff = before.sharing.handoff();
      assert.ok(handoff);
      yield* before.quit();

      const failing = yield* f.start();
      yield* failing.sharing.resume(handoff);
      yield* failing.sharing.signOut({ stopNewSignIns: false });
      const history = join(f.userData, "remote-access-sign-ins.json");
      yield* Effect.promise(() => writeFile(history, "{"));

      const signedOut = Effect.fn(function* (sharing: Sharing) {
        expect(yield* device.signedIn()).toBe(false);
        expect(yield* f.status(google)).toBe(401);
        expect((yield* browsersOf(sharing)).newSignInsStopped).toBe(true);
        expect((yield* f.browser().signIn(passkey)).status).toBe(403);
      });
      const damaged = yield* f.start();
      const retrying = yield* damaged.sharing.resume(handoff).pipe(Effect.forkScoped);
      yield* first(damaged.sharing.changes().pipe(Stream.filter((s) => s.restorePending === true)));
      yield* failing.quit();
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(retrying);
      yield* signedOut(damaged.sharing);
      yield* damaged.quit();
      // By now the history is readable again, and the launcher still has the same list.
      yield* Effect.promise(() => readFile(history, "utf8").then(JSON.parse));
      const { sharing } = yield* f.start();
      yield* sharing.resume(handoff);
      yield* signedOut(sharing);
    }),
);

it.live("an address change needs the owner when passkeys stop working or work again", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const { sharing } = yield* f.start();
    yield* sharing.configure(f.input);
    const { passkey } = yield* f.addDevice(sharing);
    yield* sharing.configure({ ...f.input, enabled: false });
    const moved = { ...f.input, publicOrigin: "https://new.tailnet.ts.net" };
    for (const attempt of [
      sharing.configure(moved),
      sharing.updatePreferences({ bind: moved.bind, port: moved.port }),
    ])
      expect((yield* attempt.pipe(Effect.flip)).message).toContain("Only the owner");
    yield* sharing.configure({ ...moved, ownerConfirmed: true });
    expect((yield* passkeysOf(sharing)).passkeys).toMatchObject([{ origin, works: false }]);
    yield* sharing.configure({ ...moved, enabled: false });
    // No passkey belongs to the new address, but going back lets the earlier devices in again.
    const back = { bind: f.input.bind, port: f.input.port, publicOrigin: origin };
    const refused = Effect.fn(function* () {
      for (const attempt of [sharing.configure(f.input), sharing.updatePreferences(back)])
        expect((yield* attempt.pipe(Effect.flip)).message).toContain("Only the owner");
      expect((yield* passkeysOf(sharing)).passkeys).toMatchObject([{ works: false }]);
    });
    yield* refused();
    // The same from an address without passkeys, and from none.
    yield* sharing.updatePreferences({ ...back, publicOrigin: "https://other.tailnet.ts.net" });
    yield* refused();
    yield* sharing.updatePreferences({ bind: back.bind, port: back.port, ownerConfirmed: true });
    yield* refused();
    yield* sharing.configure({ ...f.input, ownerConfirmed: true });
    expect((yield* passkeysOf(sharing)).passkeys).toMatchObject([{ works: true }]);
    expect((yield* f.browser().signIn(passkey)).status).toBe(200);
  }),
);

it.live("turning Google off needs the owner, and leaves only passkeys and codes", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const { sharing } = yield* f.start();
    yield* sharing.configure({ ...f.google, enabled: true });
    const cookie = yield* f.signIn(mac);
    const { passkey } = yield* f.addDevice(sharing);
    const handoff = sharing.handoff();
    assert.ok(handoff);
    yield* sharing.configure({ ...f.input, enabled: false });
    expect((yield* sharing.configure(f.input).pipe(Effect.flip)).message).toContain(
      "Only the owner",
    );
    yield* sharing.configure({ ...f.input, ownerConfirmed: true });
    expect(yield* f.status(cookie)).toBe(401);
    const page = yield* f.browser().send("/auth/login");
    expect(page.body).not.toMatch(/accounts\.google|g_id_signin/);
    // Google's callback is an ordinary request now, so it needs Cake's own Origin.
    const callback = yield* f.send(
      "/auth/google/callback",
      { Origin: "null", "Content-Type": "application/x-www-form-urlencoded" },
      "credential=x&g_csrf_token=y",
    );
    expect(callback).toMatchObject({ status: 403, body: "Unexpected Origin" });
    expect((yield* f.browser().signIn(passkey)).status).toBe(200);
  }),
);

it.live("asks for settings that an address with sign-in can work with", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const { sharing } = yield* f.start();
    const refusal = (input: DesktopSharingRequest) =>
      sharing.configure({ ...input, ownerConfirmed: true }).pipe(
        Effect.flip,
        Effect.map(({ message }) => message),
      );
    expect(yield* refusal({ ...f.input, bind: "192.168.1.10" })).toMatch(/127\.0\.0\.1/);
    expect(yield* refusal({ ...f.input, port: 0 })).toMatch(/fixed port/);
    const { publicOrigin: _origin, ...local } = f.google;
    expect(yield* refusal({ ...local, enabled: true })).toMatch(/internet address/);
    yield* sharing.configure({ ...f.input, publicOrigin: "https://192.168.1.10" });
    expect((yield* sharing.startPasskeySetup().pipe(Effect.flip)).message).toMatch(/name/);
  }),
);

it.live("a linked file streams only to a signed-in browser, and until it signs out", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const { sharing } = yield* f.start();
    yield* sharing.configure(f.input);
    const { device } = yield* f.addDevice(sharing);
    const path = join(f.userData, "clip.mp4");
    yield* Effect.promise(() => writeFile(path, Buffer.alloc(40_000_000, 97)));
    const metadata = yield* Effect.promise(() => stat(path, { bigint: true }));
    const address = `/linked-files/${publishLinkedFile(path, metadata, "video/mp4")}`;
    expect((yield* f.send(address)).status).toBe(401);
    const received = yield* Effect.promise(async () => {
      const response = await new Promise<IncomingMessage>((resolve, reject) =>
        httpRequest(
          {
            hostname: "127.0.0.1",
            port: f.input.port,
            path: address,
            headers: { Host: new URL(origin).host, Cookie: device.session() },
          },
          resolve,
        )
          .once("error", reject)
          .end(),
      );
      expect(response.statusCode).toBe(200);
      await Effect.runPromise(sharing.signOut({ stopNewSignIns: false }));
      let bytes = 0;
      response.on("data", (data: Buffer) => (bytes += data.length));
      await new Promise((resolve) => response.once("close", resolve).once("error", resolve));
      return bytes;
    });
    expect(received).toBeLessThan(40_000_000);
    expect((yield* device.send(address)).status).toBe(401);
  }),
);
