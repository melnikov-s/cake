import assert from "node:assert/strict";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { expect } from "vitest";
import { makePasskeyRegistry } from "../../src/services/remote-access/PasskeyRegistry";
import { makePasskeyHost, type PasskeyHost } from "./fixtures/passkey-host";
import { mac } from "./fixtures/signed-in-sharing";
import {
  makeSoftwarePasskey,
  type Claims,
  type SoftwarePasskey,
} from "./fixtures/software-passkey";

const origin = "https://laptop.tailnet.ts.net";
const minutes = (count: number) => count * 60 * 1000;
const files = Layer.merge(NodeFileSystem.layer, NodePath.layer);

/** One browser: its cookies, and what the pages' script would send. */
const makeBrowser = ({ port }: PasskeyHost) => {
  const cookies = new Map<string, string>();
  const send = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: {
        Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        "User-Agent": mac,
        ...(body === undefined
          ? null
          : { Origin: origin, "Content-Type": "application/json", ...headers }),
      },
      ...(body === undefined ? null : { method: "POST", body: JSON.stringify(body) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [name = "", value = ""] = cookie.split(";")[0]!.split("=");
      cookies.set(name, value);
    }
    return { status: response.status, headers: response.headers, text: await response.text() };
  };
  const post = async (path: string, body: unknown, headers?: Record<string, string>) => {
    const { status, text } = await send(path, body, headers);
    return { status, body: JSON.parse(text) };
  };
  const challenge = async () => {
    const { body } = await post("/auth/passkey/options", {});
    return String(body.challenge);
  };
  return {
    cookies,
    send,
    post,
    challenge,
    begin: (code: string) => post("/auth/passkey/setup", { code }),
    create: async (code: string, passkey: SoftwarePasskey, claims?: Claims) => {
      const { status, body } = await post("/auth/passkey/setup", { code });
      return status === 200
        ? post("/auth/passkey/create", { code, credential: passkey.create(body.challenge, claims) })
        : { status, body };
    },
    signIn: async (passkey: SoftwarePasskey, claims?: Claims) =>
      post("/auth/passkey/sign-in", { credential: passkey.get(await challenge(), claims) }),
    signedIn: async () => (await send("/auth/session")).status === 204,
  };
};

const setup = Effect.fn("PasskeySignInTest.setup")(function* () {
  const host = yield* makePasskeyHost(() => origin);
  const newCode = () => {
    const { url } = host.registry.startSetup(origin);
    const code = new URL(url).hash.slice(1);
    assert.ok(code);
    return code;
  };
  const addDevice = async (
    options?: Parameters<typeof makeSoftwarePasskey>[1],
    claims?: Claims,
  ) => {
    const passkey = makeSoftwarePasskey(origin, options);
    const reply = await makeBrowser(host).create(newCode(), passkey, claims);
    expect(reply).toEqual({ status: 200, body: {} });
    return passkey;
  };
  const passkeys = () => host.registry.describe(origin).passkeys;
  return { ...host, newCode, addDevice, passkeys, browser: () => makeBrowser(host) };
});
const rejected = { status: 403, body: { message: expect.stringMatching(/couldn’t verify/) } };
const expired = { status: 403, body: { message: expect.stringMatching(/took too long/) } };
const noCode = { status: 403, body: { message: expect.stringMatching(/code no longer works/) } };

it.live("adds a device with a code, and signs in with its passkey", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const phone = f.browser();
      const passkey = makeSoftwarePasskey(origin);
      expect(await phone.signedIn()).toBe(false);
      expect((await phone.create(f.newCode(), passkey)).status).toBe(200);
      expect(await phone.signedIn()).toBe(true);
      expect(f.passkeys()).toMatchObject([{ name: "Mac", origin, works: true }]);

      const later = f.browser();
      expect((await later.signIn(passkey)).status).toBe(200);
      expect(await later.signedIn()).toBe(true);
      expect(f.passkeys()[0]?.lastUsedAt).toBe(f.clock.now);
    });
  }),
);

it.live("requires the device to check the person, when creating and at every sign-in", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const visitor = f.browser();
      const code = f.newCode();
      const { body } = await visitor.begin(code);
      expect(body.authenticatorSelection).toMatchObject({
        userVerification: "required",
        residentKey: "required",
      });
      expect((await visitor.post("/auth/passkey/options", {})).body.userVerification).toBe(
        "required",
      );
      const careless = makeSoftwarePasskey(origin);
      expect(await visitor.create(code, careless, { userVerified: false })).toEqual(rejected);
      expect(f.passkeys()).toEqual([]);

      const passkey = await f.addDevice();
      expect(await visitor.signIn(passkey, { userVerified: false })).toEqual(rejected);
      expect(await visitor.signedIn()).toBe(false);
    });
  }),
);

it.live.each([
  { name: "another origin", claims: { origin: "https://evil.example" } },
  { name: "another port of the address", claims: { origin: `${origin}:8443` } },
  { name: "the address without HTTPS", claims: { origin: origin.replace("https", "http") } },
  { name: "another relying party", claims: { rpId: "tailnet.ts.net" } },
  { name: "a frame on another site", claims: { crossOrigin: true } },
  { name: "the other kind of answer", claims: { type: "payment.get" } },
] as const)("refuses an answer for $name", ({ claims }) =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const visitor = f.browser();
      expect(await visitor.create(f.newCode(), makeSoftwarePasskey(origin), claims)).toEqual(
        rejected,
      );
      expect(f.passkeys()).toEqual([]);
      const passkey = await f.addDevice();
      expect(await visitor.signIn(passkey, claims)).toEqual(rejected);
      expect(await visitor.signedIn()).toBe(false);
    });
  }),
);

it.live("takes each challenge once, for a while, and only from the browser it was made for", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const passkey = await f.addDevice();
      const visitor = f.browser();
      const answer = { credential: passkey.get(await visitor.challenge()) };

      // Another browser, with a cookie of its own.
      const other = f.browser();
      const otherChallenge = await other.challenge();
      expect(await other.post("/auth/passkey/sign-in", answer)).toEqual(rejected);
      // A challenge that Cake never issued, and one for creating a passkey.
      for (const challenge of ["AAAA", "A".repeat(72), `${otherChallenge}A`])
        expect(
          await other.post("/auth/passkey/sign-in", { credential: passkey.get(challenge) }),
        ).toEqual(rejected);
      const { body } = await other.begin(f.newCode());
      expect(
        await other.post("/auth/passkey/sign-in", { credential: passkey.get(body.challenge) }),
      ).toEqual(rejected);
      expect(await other.signedIn()).toBe(false);

      const both = await Promise.all([
        visitor.post("/auth/passkey/sign-in", answer),
        visitor.post("/auth/passkey/sign-in", answer),
      ]);
      expect(both.map(({ status }) => status).sort()).toEqual([200, 403]);
      expect(await visitor.post("/auth/passkey/sign-in", answer)).toEqual(expired);

      const late = passkey.get(await visitor.challenge());
      f.clock.now += minutes(10);
      expect(await visitor.post("/auth/passkey/sign-in", { credential: late })).toEqual(expired);
    });
  }),
);

it.live("refuses an unknown passkey, a removed one, and another key under a known ID", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const passkey = yield* Effect.promise(() => f.addDevice());
    const visitor = f.browser();
    yield* Effect.promise(async () => {
      expect(await visitor.signIn(makeSoftwarePasskey(origin))).toEqual(rejected);
      const forged = makeSoftwarePasskey(origin).get(await visitor.challenge());
      expect(
        await visitor.post("/auth/passkey/sign-in", {
          credential: { ...forged, id: passkey.id, rawId: passkey.id },
        }),
      ).toEqual(rejected);
      expect((await visitor.signIn(passkey)).status).toBe(200);
      expect(await visitor.signedIn()).toBe(true);
    });
    yield* f.registry.remove(f.passkeys()[0]!.id);
    yield* Effect.promise(async () => {
      expect(await visitor.signedIn()).toBe(false);
      // The same answer as for a passkey that never existed.
      expect(await visitor.signIn(passkey)).toEqual(
        await visitor.signIn(makeSoftwarePasskey(origin)),
      );
      expect(await visitor.signedIn()).toBe(false);
    });
  }),
);

it.live("refuses a passkey that is removed while its answer is being checked", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const passkey = yield* Effect.promise(() => f.addDevice());
    const visitor = f.browser();
    const challenge = yield* Effect.promise(() => visitor.challenge());
    // Removed right after the lookup, before the signature is verified.
    const { at } = f.registry;
    const { id } = f.passkeys()[0]!;
    let removal: Promise<void> | undefined;
    Object.assign(f.registry, {
      at: (address: string) => {
        const found = at(address);
        removal ??= Effect.runPromise(f.registry.remove(id));
        return found;
      },
    });
    const reply = yield* Effect.promise(() =>
      visitor.post("/auth/passkey/sign-in", { credential: passkey.get(challenge) }),
    );
    yield* Effect.promise(async () => removal);
    expect(reply).toEqual(rejected);
    expect(f.auth.browsers()).toEqual([]);
  }),
);

it.live("accepts a code once, until it expires, is cancelled or is replaced", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const visitor = f.browser();
      const add = (code: string) => visitor.create(code, makeSoftwarePasskey(origin));

      const used = f.newCode();
      expect((await add(used)).status).toBe(200);
      expect(await add(used)).toEqual(noCode);

      const late = f.newCode();
      const begun = await visitor.begin(late);
      f.clock.now += minutes(5);
      expect(await add(late)).toEqual(noCode);
      // Expiring counts for a device that has already started, too.
      expect(
        await visitor.post("/auth/passkey/create", {
          code: late,
          credential: makeSoftwarePasskey(origin).create(begun.body.challenge),
        }),
      ).toEqual(noCode);

      const cancelled = f.newCode();
      const started = await visitor.begin(cancelled);
      f.registry.cancelSetup();
      expect(
        await visitor.post("/auth/passkey/create", {
          code: cancelled,
          credential: makeSoftwarePasskey(origin).create(started.body.challenge),
        }),
      ).toEqual(noCode);

      const replaced = f.newCode();
      const current = f.newCode();
      expect(await add(replaced)).toEqual(noCode);
      expect((await add(current)).status).toBe(200);
      for (const guess of ["", "guess", current.slice(0, -1), "x".repeat(65)])
        expect((await add(guess)).status).toBe(403);
      expect(f.passkeys()).toHaveLength(2);
    });
  }),
);

it.live("lets one of two devices win that use the same code at the same time", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const code = f.newCode();
      const devices = await Promise.all(
        Array.from({ length: 8 }, async () => {
          const browser = f.browser();
          const { body } = await browser.begin(code);
          const credential = makeSoftwarePasskey(origin).create(body.challenge);
          return { browser, credential };
        }),
      );
      const replies = await Promise.all(
        devices.map(({ browser, credential }) =>
          browser.post("/auth/passkey/create", { code, credential }),
        ),
      );
      expect(replies.filter(({ status }) => status === 200)).toHaveLength(1);
      expect(f.passkeys()).toHaveLength(1);
      expect(f.auth.browsers()).toHaveLength(1);
    });
  }),
);

it.live("doesn't let a signed-in browser add a passkey without a code from the Mac", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const passkey = await f.addDevice();
      const remote = f.browser();
      await remote.signIn(passkey);
      expect(await remote.signedIn()).toBe(true);
      const { body } = await remote.post("/auth/passkey/options", {});
      expect(await remote.begin("")).toEqual(noCode);
      expect(
        await remote.post("/auth/passkey/create", {
          code: "",
          credential: makeSoftwarePasskey(origin).create(body.challenge),
        }),
      ).toEqual(noCode);
      expect(f.passkeys()).toHaveLength(1);
    });
  }),
);

it.live("refuses requests that another site could cause", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const passkey = await f.addDevice();
      const visitor = f.browser();
      const code = f.newCode();
      for (const headers of [
        { Origin: "https://evil.example" },
        { Origin: "null" },
        { Origin: "" },
        { "Content-Type": "text/plain" },
        { "Content-Type": "application/x-www-form-urlencoded" },
      ] as Record<string, string>[]) {
        expect(await visitor.post("/auth/passkey/setup", { code }, headers)).toEqual(rejected);
        const credential = passkey.get(await visitor.challenge());
        expect(await visitor.post("/auth/passkey/sign-in", { credential }, headers)).toEqual(
          rejected,
        );
      }
      expect(await visitor.signedIn()).toBe(false);
    });
  }),
);

it.live("tells a visitor the same with and without passkeys and codes", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const seen = async () => {
        const visitor = f.browser();
        const anonymous = (text: string) =>
          text.replaceAll(/&quot;challenge&quot;:&quot;[\w-]+&quot;/g, "CHALLENGE");
        const page = async (path: string) => {
          const { status, text, headers } = await visitor.send(path);
          return [status, anonymous(text), headers.get("content-security-policy")];
        };
        const { body } = await visitor.post("/auth/passkey/options", {});
        return [
          await page("/auth/login"),
          await page("/auth/login?return=%2Fsession%2Fsecret"),
          await page("/auth/setup"),
          { ...body, challenge: "" },
          await visitor.begin("guess"),
          await visitor.signIn(makeSoftwarePasskey(origin)),
        ];
      };
      const before = await seen();
      expect(JSON.stringify(before)).toContain("CHALLENGE");
      const passkey = await f.addDevice();
      f.newCode();
      const after = await seen();
      expect(after).toEqual(before);
      for (const secret of [passkey.id, f.passkeys()[0]!.id, "allowCredentials"])
        expect(JSON.stringify(after)).not.toContain(secret);
    });
  }),
);

it.live("keeps the owner's sign-in and setup alive while strangers start thousands", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const passkey = await f.addDevice();
      const code = f.newCode();
      const owner = f.browser();
      const phone = f.browser();
      const challenge = await owner.challenge();
      const { body } = await phone.begin(code);
      const strangers = Array.from({ length: 40 }, () => f.browser());
      for (let round = 0; round < 25; round++)
        await Promise.all(
          strangers.flatMap((stranger) => [stranger.challenge(), stranger.begin("guess")]),
        );
      expect(
        (await owner.post("/auth/passkey/sign-in", { credential: passkey.get(challenge) })).status,
      ).toBe(200);
      const credential = makeSoftwarePasskey(origin).create(body.challenge);
      expect((await phone.post("/auth/passkey/create", { code, credential })).status).toBe(200);
    });
  }),
);

it.live("doesn't read more than a passkey needs", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const visitor = f.browser();
      const refused = await visitor
        .post("/auth/passkey/setup", { code: "x".repeat(1024 * 1024) })
        .then(({ status }) => status)
        .catch(() => 403);
      expect(refused).toBe(403);
      expect(await visitor.post("/auth/passkey/sign-in", ["not", "a", "body"])).toEqual(rejected);
    });
  }),
);

it.live("ignores the counter of a synced passkey, and refuses a copy of any other", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const visitor = f.browser();
      const synced = await f.addDevice({ synced: true }, { counter: 7 });
      for (const counter of [0, 5, 0, 3])
        expect((await visitor.signIn(synced, { counter })).status).toBe(200);

      const silent = await f.addDevice({ synced: false });
      for (const counter of [0, 0, 0])
        expect((await visitor.signIn(silent, { counter })).status).toBe(200);

      const key = await f.addDevice({ synced: false }, { counter: 7 });
      expect((await visitor.signIn(key, { counter: 8 })).status).toBe(200);
      for (const counter of [8, 2, 0])
        expect(await visitor.signIn(key, { counter })).toEqual(rejected);

      // Two copies that both know the last counter.
      const challenges = [await visitor.challenge(), await visitor.challenge()];
      const replies = await Promise.all(
        challenges.map((challenge) =>
          visitor.post("/auth/passkey/sign-in", { credential: key.get(challenge, { counter: 9 }) }),
        ),
      );
      expect(replies.map(({ status }) => status).sort()).toEqual([200, 403]);
    });
  }),
);

it.live("keeps only public keys, and never the code, on disk and in what others may see", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const passkey = await f.addDevice();
      const code = f.newCode();
      const saved = await readFile(join(f.directory, "remote-access-passkeys.json"), "utf8");
      expect(Object.keys(JSON.parse(saved).passkeys[0]).sort()).toEqual(
        [
          "addedAt",
          "counter",
          "credentialId",
          "id",
          "name",
          "origin",
          "publicKey",
          "synced",
        ].sort(),
      );
      const described = JSON.stringify(f.registry.describe(origin));
      expect(f.registry.describe(origin).setupExpires).toBe(f.clock.now + minutes(5));
      for (const text of [saved, described]) expect(text).not.toContain(code);
      expect(described).not.toContain(passkey.id);
    });
  }),
);

const reopen = (directory: string) =>
  makePasskeyRegistry(directory).pipe(Effect.provide(files), Effect.scoped);

it.live("keeps passkeys and removals across a restart, for one exact address", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      await f.addDevice();
      await f.addDevice();
    });
    const [first, second] = f.passkeys();
    expect([first?.name, second?.name]).toEqual(["Mac", "Mac 2"]);
    yield* f.registry.rename(second!.id, "  Office Mac ");
    yield* f.registry.remove(first!.id);
    expect((yield* Effect.flip(f.registry.remove(first!.id))).message).toMatch(/no longer exists/);
    for (const name of ["", "   ", "x".repeat(65), "a\nb"])
      expect((yield* Effect.flip(f.registry.rename(second!.id, name))).message).toMatch(/1 to 64/);

    const next = yield* reopen(f.directory);
    expect(next.describe(origin).passkeys).toMatchObject([{ name: "Office Mac", works: true }]);
    for (const other of ["https://new.tailnet.ts.net", `${origin}:8443`, undefined]) {
      expect(next.describe(other).passkeys).toMatchObject([{ name: "Office Mac", works: false }]);
      expect(next.at(other ?? "")).toEqual([]);
    }
    // A code is only ever in memory.
    f.newCode();
    expect((yield* reopen(f.directory)).describe(origin).setupExpires).toBeUndefined();
  }),
);

it.live.each([
  { name: "is broken", content: "{" },
  { name: "is empty", content: "" },
  { name: "comes from a later Cake", content: '{"version":2,"passkeys":[]}' },
  { name: "may not be read", content: undefined },
])("refuses every sign-in when the file $name, until a device is added again", ({ content }) =>
  Effect.gen(function* () {
    const f = yield* setup();
    const passkey = yield* Effect.promise(() => f.addDevice());
    const file = join(f.directory, "remote-access-passkeys.json");
    const saved = yield* Effect.promise(() => readFile(file, "utf8"));
    yield* Effect.promise(() =>
      content === undefined ? chmod(file, 0) : writeFile(file, content),
    );
    const next = yield* makePasskeyRegistry(f.directory).pipe(Effect.provide(files));
    Object.assign(f.registry, next);
    const visitor = f.browser();
    yield* Effect.promise(async () => {
      expect(next.describe(origin)).toEqual({ passkeys: [], unreadable: true });
      expect(await visitor.signIn(passkey)).toEqual(rejected);
      const again = await f.addDevice();
      expect((await visitor.signIn(again)).status).toBe(200);
      expect(next.describe(origin)).toMatchObject({ unreadable: false });
      // Kept, because a later Cake may still be able to read it.
      const aside = join(f.directory, "remote-access-passkeys.unreadable.json");
      await chmod(aside, 0o600);
      expect(await readFile(aside, "utf8")).toBe(content ?? saved);
    });
  }),
);

it.live("doesn't sign in a device whose passkey couldn't be saved", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const code = f.newCode();
      await chmod(f.directory, 0o500);
      const visitor = f.browser();
      const reply = await visitor.create(code, makeSoftwarePasskey(origin));
      await chmod(f.directory, 0o700);
      expect(reply).toMatchObject({
        status: 403,
        body: { message: expect.stringMatching(/couldn’t save/) },
      });
      expect(f.passkeys()).toEqual([]);
      expect(await visitor.signedIn()).toBe(false);
      expect(await visitor.begin(code)).toEqual(noCode);
    });
  }),
);

it.live("a new passkey signs nobody in before it is saved, or when saving it fails", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const slow = {
      hold: false,
      started: Promise.withResolvers<void>(),
      disk: Promise.withResolvers<void>(),
    };
    const slowFiles = Layer.effect(
      FileSystem.FileSystem,
      Effect.map(FileSystem.FileSystem, (fs) => ({
        ...fs,
        rename: (from: string, to: string) =>
          Effect.suspend(() => {
            if (!slow.hold) return fs.rename(from, to);
            slow.started.resolve();
            return Effect.promise(() => slow.disk.promise).pipe(
              Effect.andThen(fs.rename(`${from}.missing`, to)),
            );
          }),
      })),
    ).pipe(Layer.provide(NodeFileSystem.layer));
    const registry = yield* makePasskeyRegistry(f.directory).pipe(
      Effect.provide(Layer.merge(slowFiles, NodePath.layer)),
    );
    Object.assign(f.registry, registry);
    yield* Effect.promise(async () => {
      const kept = await f.addDevice();
      slow.hold = true;
      const passkey = makeSoftwarePasskey(origin);
      const phone = f.browser();
      const laptop = f.browser();
      const creating = phone.create(f.newCode(), passkey);
      await slow.started.promise;
      const early = await laptop.signIn(passkey);
      const shown = f.passkeys().length;
      slow.disk.resolve();
      expect((await creating).status).toBe(403);
      expect(await laptop.signedIn()).toBe(false);
      expect(early).toEqual(rejected);
      expect(shown).toBe(1);
      slow.hold = false;
      expect(await laptop.signIn(passkey)).toEqual(rejected);
      for (const browser of [phone, laptop]) expect(await browser.signedIn()).toBe(false);
      // What is saved later doesn't bring it back.
      expect((await laptop.signIn(kept)).status).toBe(200);
      await f.addDevice();
    });
    const next = yield* reopen(f.directory);
    expect(next.describe(origin).passkeys.map(({ name }) => name)).toEqual(["Mac", "Mac 2"]);
  }),
);

it.live("keeps a change to another passkey that was made while a new one was being saved", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      await f.addDevice();
      const [first] = f.passkeys();
      const adding = f.addDevice();
      const renaming = Effect.runPromise(f.registry.rename(first!.id, "Office Mac"));
      await Promise.all([adding, renaming]);
    });
    expect(
      f
        .passkeys()
        .map(({ name }) => name)
        .sort(),
    ).toEqual(["Mac", "Office Mac"].sort());
    const next = yield* reopen(f.directory);
    expect(next.describe(origin).passkeys).toEqual(f.passkeys());
  }),
);

it.live("refuses a new passkey under another ID than the device signed", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const code = f.newCode();
      const visitor = f.browser();
      const { body } = await visitor.begin(code);
      const { id } = makeSoftwarePasskey(origin);
      const credential = { ...makeSoftwarePasskey(origin).create(body.challenge), id, rawId: id };
      expect(await visitor.post("/auth/passkey/create", { code, credential })).toEqual(rejected);
      expect(f.passkeys()).toEqual([]);
    });
  }),
);

it.live("says why a valid passkey is not let in", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    yield* Effect.promise(async () => {
      const passkey = await f.addDevice();
      f.signIns.stopped = true;
      const visitor = f.browser();
      expect(await visitor.signIn(passkey)).toEqual({
        status: 403,
        body: { message: expect.stringMatching(/^New sign-ins are stopped/) },
      });
      expect(f.signIns.events.at(-1)).toMatchObject({
        type: "refused",
        account: "Mac",
        passkey: true,
        reason: "stopped",
      });
      // A stranger can't add an entry.
      const { length } = f.signIns.events;
      expect(await visitor.signIn(makeSoftwarePasskey(origin))).toEqual(rejected);
      expect(f.signIns.events).toHaveLength(length);
      expect(await visitor.signedIn()).toBe(false);
    });
  }),
);
