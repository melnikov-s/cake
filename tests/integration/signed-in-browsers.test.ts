import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, Fiber, Option, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";
import { DesktopSharingHandoff } from "../../src/contracts/desktop/desktop-sharing-data";
import type { SignedInBrowsers } from "../../src/contracts/desktop/signed-in-browsers";
import * as signedInBrowsers from "../../src/domain/remote-access/signedInBrowsers";
import { BackendRpc } from "../../src/ipc/protocol/BackendRpc";
import { CakeRpc } from "../../src/ipc/protocol/CakeRpc";
import { signInIdHeader } from "../../src/ipc/protocol/RendererConnectionMiddleware";
import { DesktopSharing } from "../../src/services/electron/DesktopSharing";
import { connectClient } from "./fixtures/network-client";
import { historyFile, iPhone, mac, signedInSharing } from "./fixtures/signed-in-sharing";

const first = <A, E>(stream: Stream.Stream<A, E>) =>
  stream.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
/** What the desktop app sees. */
const onDesktop = (sharing: DesktopSharing["Service"]) =>
  Stream.unwrap(
    signedInBrowsers
      .observe(undefined)
      .pipe(Effect.provideService(DesktopSharing, DesktopSharing.of(sharing))),
  );
const seen = Effect.fn("SignedInBrowsersTest.seen")(function* (
  sharing: DesktopSharing["Service"],
  matches: (state: SignedInBrowsers) => boolean = () => true,
) {
  const state = yield* first(
    onDesktop(sharing).pipe(Stream.filter((value) => value !== null && matches(value))),
  );
  assert.ok(state);
  return state;
});
const ended = ({ history }: SignedInBrowsers) =>
  history.map((record) => (record._tag === "SignedIn" ? record.ended?.reason : record.reason));

it.live("lists the signed-in browsers and signs one out while the other stays connected", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    const { sharing } = yield* f.start();
    expect(yield* seen(sharing)).toEqual({ browsers: [], history: [], newSignInsStopped: false });
    yield* sharing.configure(f.input);
    const beforeSignIn = Date.now();
    const phone = yield* f.signIn(iPhone);
    const laptop = yield* f.signIn(mac);
    const phoneSocket = yield* f.socket(phone);
    const { client } = yield* f.connect(laptop);

    const list = yield* first(client["signedInBrowsers.observe"]());
    assert.ok(list);
    expect(
      Object.fromEntries(
        list.browsers.map(({ device, account, connected, current }) => [
          device,
          { account, connected, current },
        ]),
      ),
    ).toEqual({
      "Safari on iPhone": { account: "owner@gmail.com", connected: true, current: false },
      "Chrome on Mac": { account: "owner@gmail.com", connected: true, current: true },
    });
    const observedAt = Date.now();
    for (const { signedInAt, lastActiveAt } of list.browsers) {
      expect(signedInAt).toBeGreaterThanOrEqual(beforeSignIn);
      expect(signedInAt).toBeLessThanOrEqual(observedAt);
      expect(lastActiveAt).toBeGreaterThanOrEqual(signedInAt);
    }
    expect((yield* seen(sharing)).browsers.some(({ current }) => current)).toBe(false);
    // Nothing that reaches a page or the disk can be used as, or traced to, a cookie.
    for (const cookie of [phone, laptop]) {
      const secret = cookie.split("=")[1]!;
      const hash = createHash("sha256").update(secret).digest("base64url");
      for (const text of [JSON.stringify(list), yield* f.saved()]) {
        expect(text).not.toContain(secret);
        expect(text).not.toContain(hash);
      }
    }
    // A page can't pass for another browser.
    const other = list.browsers.find(({ current }) => !current)!;
    const forged = yield* first(
      client["signedInBrowsers.observe"](undefined, { headers: { [signInIdHeader]: other.id } }),
    );
    expect(forged?.browsers.find(({ current }) => current)?.device).toBe("Chrome on Mac");

    yield* client["signedInBrowsers.signOut"]({ browserId: other.id, stopNewSignIns: false });
    yield* Effect.promise(() =>
      vi.waitFor(() => expect(phoneSocket.ws.readyState).toBe(phoneSocket.ws.CLOSED)),
    );
    expect(yield* f.status(phone)).toBe(401);
    expect(yield* f.socket(phone).pipe(Effect.flip)).toBeInstanceOf(Error);
    expect(yield* f.status(laptop)).toBe(204);
    const after = yield* first(client["signedInBrowsers.observe"]());
    expect(after?.browsers.map(({ device }) => device)).toEqual(["Chrome on Mac"]);
    expect(after && ended(after)).toEqual([undefined, "signed-out"]);
    // It may sign in again, because new sign-ins were not stopped.
    expect(yield* f.status(yield* f.signIn(iPhone))).toBe(204);
  }),
);

it.live("signs all browsers out, from the desktop app and from one of them", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    const { sharing } = yield* f.start();
    yield* sharing.configure(f.input);
    const cookies = [yield* f.signIn(iPhone), yield* f.signIn(mac)];
    const sockets = yield* Effect.forEach(cookies, (cookie) => f.socket(cookie));
    yield* signedInBrowsers
      .signOut(undefined, { stopNewSignIns: false })
      .pipe(Effect.provideService(DesktopSharing, sharing));
    for (const { ws } of sockets)
      yield* Effect.promise(() => vi.waitFor(() => expect(ws.readyState).toBe(ws.CLOSED)));
    for (const cookie of cookies) expect(yield* f.status(cookie)).toBe(401);
    expect((yield* seen(sharing)).browsers).toEqual([]);

    const cookie = yield* f.signIn(mac);
    const { client } = yield* f.connect(cookie);
    // The answer has no connection left to travel on.
    yield* client["signedInBrowsers.signOut"]({ stopNewSignIns: true }).pipe(Effect.exit);
    const state = yield* seen(sharing, ({ browsers }) => browsers.length === 0);
    expect(state.newSignInsStopped).toBe(true);
    expect(yield* f.status(cookie)).toBe(401);
    expect(ended(state)).toEqual(["signed-out", "signed-out", "signed-out"]);
  }),
);

it.live("keeps refused accounts in a private, bounded history that survives a restart", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    const before = yield* f.start();
    yield* before.sharing.configure(f.input);
    yield* f.signIn(iPhone);
    // Google didn't vouch for this one, so it is not worth a record.
    expect((yield* f.attempt(mac, { credential: "forged" })).status).toBe(403);
    for (let count = 0; count < 3; count++)
      expect((yield* f.attempt(mac, { email: "Stranger@gmail.com" })).status).toBe(403);
    const state = yield* seen(before.sharing);
    expect(state.history).toMatchObject([
      {
        _tag: "Refused",
        account: "stranger@gmail.com",
        device: "Chrome on Mac",
        reason: "not-approved",
        attempts: 3,
      },
      { _tag: "SignedIn", account: "owner@gmail.com", device: "Safari on iPhone" },
    ]);
    expect(state.browsers).toHaveLength(1);
    // Strangers with many accounts push out each other, never the owner's sign-ins.
    for (let count = 0; count < 25; count++)
      yield* f.attempt("<script>alert(1)</script>".repeat(100), {
        email: `stranger-${count}@gmail.com`,
      });
    yield* before.quit();

    const { mode } = yield* Effect.promise(() => stat(join(f.userData, historyFile)));
    expect(mode & 0o777).toBe(0o600);
    expect(yield* f.saved()).not.toContain("script");
    const { history } = yield* seen((yield* f.start()).sharing);
    expect(history.filter(({ _tag }) => _tag === "Refused")).toHaveLength(20);
    expect(history[0]).toMatchObject({
      account: "stranger-24@gmail.com",
      device: "Unknown browser",
    });
    expect(history.at(-1)).toMatchObject({
      account: "owner@gmail.com",
      ended: { reason: "cake-quit" },
    });
  }),
);

it.live("stops new sign-ins until the desktop app allows them, also after a restart", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    const before = yield* f.start();
    yield* before.sharing.configure(f.input);
    const phone = yield* f.signIn(iPhone);
    const laptop = yield* f.signIn(mac);
    const { client } = yield* f.connect(laptop);
    const list = yield* first(client["signedInBrowsers.observe"]());
    const { id: browserId } = list!.browsers.find(({ current }) => !current)!;
    yield* client["signedInBrowsers.signOut"]({ browserId, stopNewSignIns: true });
    expect(yield* f.status(phone)).toBe(401);
    expect(yield* f.status(laptop)).toBe(204);
    const refused = yield* f.attempt(iPhone);
    expect(refused).toMatchObject({ status: 403, cookie: undefined });
    expect(refused.body).toContain("New sign-ins are stopped");
    expect((yield* first(client["signedInBrowsers.observe"]()))?.history[0]).toMatchObject({
      _tag: "Refused",
      account: "owner@gmail.com",
      reason: "stopped",
    });
    // Only the desktop app's own windows have the way back.
    const allow = "desktopSharing.allowNewSignIns";
    expect([...BackendRpc.requests.keys()]).not.toContain(allow);
    expect([...CakeRpc.requests.keys()]).toContain(allow);
    yield* before.quit();

    const { sharing } = yield* f.start();
    yield* sharing.resume();
    expect(yield* f.status(laptop)).toBe(401);
    expect((yield* f.attempt(iPhone)).status).toBe(403);
    yield* sharing.allowNewSignIns();
    expect((yield* seen(sharing)).newSignInsStopped).toBe(false);
    expect(yield* f.status(yield* f.signIn(iPhone))).toBe(204);
  }),
);

it.live("a changed sign-in policy stays offline with a visible reason, including on update", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    const before = yield* f.start();
    yield* before.sharing.configure(f.input);
    const handoff = before.sharing.handoff();
    assert.ok(handoff);
    yield* before.quit();
    // Keep an enablement ID and the exact preferences but change the sign-in policy.
    const path = join(f.userData, "desktop-sharing.json");
    const stored = JSON.parse(yield* Effect.promise(() => readFile(path, "utf8")));
    stored.fingerprint = createHash("sha256")
      .update(JSON.stringify([handoff.onlineId, false, stored.preferences]))
      .digest("hex");
    yield* Effect.promise(() => writeFile(path, JSON.stringify(stored)));
    for (const update of [undefined, handoff]) {
      const host = yield* f.start();
      yield* host.sharing.resume(update);
      expect(yield* first(host.sharing.changes())).toMatchObject({
        status: "failed",
        error: expect.stringContaining("sign-in requirements changed"),
      });
      expect(host.sharing.handoff()).toBeUndefined();
      yield* host.quit();
    }
  }),
);

it.effect(
  "sign out everyone during an update retry also revokes the waiting sessions on rollback",
  () =>
    Effect.gen(function* () {
      const f = yield* signedInSharing();
      const original = yield* f.start();
      yield* original.sharing.configure(f.input);
      const cookie = yield* f.signIn(iPhone);
      const handoff = original.sharing.handoff();
      assert.ok(handoff);
      const next = yield* f.start();
      const restoring = yield* next.sharing.resume(handoff).pipe(Effect.forkScoped);
      yield* first(next.sharing.changes().pipe(Stream.filter((s) => s.restorePending === true)));
      yield* original.quit();
      const waiting = yield* seen(next.sharing);
      expect(waiting.browsers).toMatchObject([
        { account: "owner@gmail.com", connected: false, device: "Safari on iPhone" },
      ]);
      expect(ended(waiting)).toEqual([undefined]);
      yield* next.sharing.signOut({ stopNewSignIns: true });
      expect((yield* seen(next.sharing)).browsers).toEqual([]);
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(restoring);
      expect(yield* f.status(cookie)).toBe(401);
      expect((yield* f.attempt(iPhone)).status).toBe(403);
      yield* next.quit();
      const rollback = yield* f.start();
      yield* rollback.sharing.resume(handoff);
      expect(yield* f.status(cookie)).toBe(401);
    }),
);

for (const legacy of [false, true])
  it.effect(
    `${legacy ? "legacy update" : "ordinary restart"} retries the protected listener unless Go offline intervenes`,
    () =>
      Effect.gen(function* () {
        const f = yield* signedInSharing();
        const original = yield* f.start();
        yield* original.sharing.resume();
        expect(yield* first(original.sharing.changes())).toMatchObject({ status: "disabled" });
        yield* original.sharing.configure(f.input);
        const handoff = original.sharing.handoff();
        assert.ok(handoff);
        // Hold the port with the preceding process until the next one tries to bind.
        const restart = Effect.fnUntraced(function* () {
          if (legacy) {
            yield* Effect.promise(() => rm(join(f.userData, "desktop-sharing-online")));
            yield* Effect.promise(() =>
              writeFile(
                join(f.userData, "desktop-sharing.json"),
                JSON.stringify({ version: 1, preferences: f.input }),
              ),
            );
          }
          const host = yield* f.start();
          const restoring = yield* host.sharing
            .resume(legacy ? { port: f.port, sessions: [] } : undefined)
            .pipe(Effect.forkScoped);
          const failed = yield* first(
            host.sharing.changes().pipe(Stream.filter((s) => s.status === "failed")),
          );
          expect(failed).toMatchObject({
            restorePending: true,
            error: expect.stringContaining("Retrying"),
          });
          expect(host.sharing.handoff()).toBeUndefined();
          return { ...host, restoring };
        });
        const next = yield* restart();
        yield* original.quit();
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(next.restoring);
        expect(yield* first(next.sharing.changes())).toMatchObject({
          status: "serving",
          port: f.port,
        });
        expect(yield* f.status("not-signed-in")).toBe(401);

        const cancelled = yield* restart();
        yield* next.quit();
        yield* cancelled.sharing.configure({ ...f.input, enabled: false });
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(cancelled.restoring);
        expect(yield* first(cancelled.sharing.changes())).toMatchObject({ status: "disabled" });
        yield* cancelled.quit();
        const after = yield* f.start();
        yield* after.sharing.resume(legacy ? { port: f.port, sessions: [] } : handoff);
        expect(yield* first(after.sharing.changes())).toMatchObject({ status: "disabled" });
      }),
  );

it.live("understands a history with sign-ins of a kind that a later Cake added", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    const before = yield* f.start();
    yield* before.sharing.configure(f.input);
    const cookie = yield* f.signIn(iPhone);
    const handoff = before.sharing.handoff();
    assert.ok(handoff);
    yield* before.sharing.signOut({ stopNewSignIns: true });
    yield* before.quit();
    const saved = JSON.parse(yield* f.saved());
    saved.records.unshift({ _tag: "Unheard", id: "later" });
    yield* Effect.promise(() => writeFile(join(f.userData, historyFile), JSON.stringify(saved)));
    const { sharing } = yield* f.start();
    yield* sharing.resume(handoff);
    expect(yield* f.status(cookie)).toBe(401);
    const state = yield* seen(sharing);
    expect(state.newSignInsStopped).toBe(true);
    expect(ended(state)).toEqual(["signed-out"]);
  }),
);

it.live("does not let anyone in when it can't read whether new sign-ins are stopped", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    yield* Effect.promise(async () => {
      await mkdir(f.userData, { recursive: true });
      await writeFile(join(f.userData, historyFile), "{");
    });
    const { sharing } = yield* f.start();
    yield* sharing.configure(f.input);
    expect((yield* f.attempt(iPhone)).status).toBe(403);
  }),
);

it.live("ends a sign-in when it expires, when its account is removed and when sharing stops", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    const before = yield* f.start();
    yield* before.sharing.configure(f.input);
    const cookie = yield* f.signIn(iPhone);
    const handoff = before.sharing.handoff();
    assert.ok(handoff);
    yield* before.quit();
    const { sharing } = yield* f.start();
    const [session] = handoff.sessions;
    yield* sharing.resume({
      ...handoff,
      sessions: [{ ...session!, expires: Date.now() + 1_000 }],
    });
    const socket = yield* f.socket(cookie);
    const expired = yield* seen(sharing, ({ browsers }) => browsers.length === 0);
    expect(ended(expired)).toEqual(["expired"]);
    yield* Effect.promise(() =>
      vi.waitFor(() => expect(socket.ws.readyState).toBe(socket.ws.CLOSED)),
    );
    expect(yield* f.status(cookie)).toBe(401);

    const removed = yield* f.signIn(mac);
    const { enabled: _enabled, ...preferences } = f.input;
    const google = preferences.google!;
    yield* sharing.updatePreferences({
      ...preferences,
      google: { ...google, allowedEmails: ["other@gmail.com"] },
    });
    expect(yield* f.status(removed)).toBe(401);
    yield* sharing.updatePreferences(preferences);
    yield* f.signIn(mac);
    yield* sharing.configure({ ...f.input, enabled: false });
    expect(ended(yield* seen(sharing))).toEqual(["sharing-off", "account-removed", "expired"]);
  }),
);

it.live("hands the details over when Cake updates itself, and does without them", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    const before = yield* f.start();
    yield* before.sharing.configure(f.input);
    const cookie = yield* f.signIn(iPhone);
    const { browsers } = yield* seen(before.sharing);
    const handoff = before.sharing.handoff();
    assert.ok(handoff);
    yield* before.quit();

    const next = yield* f.start();
    yield* next.sharing.resume(
      Schema.decodeUnknownSync(DesktopSharingHandoff)(JSON.parse(JSON.stringify(handoff))),
    );
    const { lastActiveAt: _active, ...details } = browsers[0]!;
    const resumed = yield* seen(next.sharing);
    expect(resumed.browsers).toMatchObject([details]);
    expect(ended(resumed)).toEqual([undefined]);
    expect(yield* f.status(cookie)).toBe(204);
    yield* next.quit();

    // From a Cake that knew only these, and to one that reads only these.
    const old = Schema.Struct({
      port: Schema.Number,
      sessions: Schema.Array(
        Schema.Struct({ key: Schema.String, email: Schema.String, expires: Schema.Number }),
      ),
    });
    const undetailed = Schema.decodeUnknownSync(old)(handoff);
    expect(Object.keys(undetailed.sessions[0]!)).toEqual(["key", "email", "expires"]);
    // The old build wrote only preferences, not a matching enablement ID.
    yield* Effect.promise(() =>
      writeFile(
        join(f.userData, "desktop-sharing.json"),
        JSON.stringify({ version: 1, preferences: f.input }),
      ),
    );
    const latest = yield* f.start();
    yield* latest.sharing.resume(undetailed);
    expect(yield* f.status(cookie)).toBe(204);
    const { browsers: unnamed } = yield* seen(latest.sharing);
    expect(unnamed).toMatchObject([
      { account: "owner@gmail.com", device: "Unknown browser", signedInAt: details.signedInAt },
    ]);
    yield* latest.sharing.signOut({ browserId: unnamed[0]!.id, stopNewSignIns: false });
    expect(yield* f.status(cookie)).toBe(401);
  }),
);

it.live("keeps browsers out that were signed out during an update that failed", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    const before = yield* f.start();
    yield* before.sharing.configure(f.input);
    const phone = yield* f.signIn(iPhone);
    const laptop = yield* f.signIn(mac);
    const handoff = before.sharing.handoff();
    assert.ok(handoff);
    yield* before.quit();

    const failing = yield* f.start();
    yield* failing.sharing.resume(handoff);
    const { browsers } = yield* seen(failing.sharing);
    yield* failing.sharing.signOut({
      browserId: browsers.find(({ device }) => device === "Safari on iPhone")!.id,
      stopNewSignIns: true,
    });
    // The launcher starts the previous build with what that one handed over.
    yield* failing.quit();
    const { sharing } = yield* f.start();
    yield* sharing.resume(handoff);
    expect(yield* f.status(phone)).toBe(401);
    expect(yield* f.status(laptop)).toBe(204);
    expect((yield* f.attempt(iPhone)).status).toBe(403);
    expect(yield* seen(sharing)).toMatchObject({
      browsers: [{ device: "Chrome on Mac" }],
      newSignInsStopped: true,
    });
  }),
);

it.live("refuses everything to clients that are not signed in", () =>
  Effect.gen(function* () {
    const f = yield* signedInSharing();
    const { sharing } = yield* f.start();
    yield* sharing.configure(f.input);
    const cookie = yield* f.signIn(iPhone);
    expect(yield* f.socket().pipe(Effect.flip)).toBeInstanceOf(Error);
    yield* sharing.signOut({ stopNewSignIns: false });
    expect(yield* f.socket(cookie).pipe(Effect.flip)).toBeInstanceOf(Error);

    // Without Google sign-in, Cake can't tell who a client is.
    yield* sharing.configure({ ...f.input, enabled: false });
    const { url } = yield* sharing.configure({
      ownerConfirmed: true,
      enabled: true,
      bind: "127.0.0.1",
      port: 0,
    });
    assert.ok(url);
    const { client } = yield* connectClient(url.replace("http:", "ws:") + "rpc", url.slice(0, -1));
    const { history } = yield* seen(sharing);
    const headers = { [signInIdHeader]: history[0]!.id };
    expect(yield* first(client["signedInBrowsers.observe"](undefined, { headers }))).toBeNull();
    const refused = yield* client["signedInBrowsers.signOut"](
      { stopNewSignIns: true },
      { headers },
    ).pipe(Effect.flip);
    expect(refused.message).toContain("signed-in browsers");
    expect((yield* seen(sharing)).newSignInsStopped).toBe(false);
  }),
);
