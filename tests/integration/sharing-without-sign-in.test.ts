import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Context, Effect, Exit, Layer, Queue, Scope, Stream } from "effect";
import { createStore, mount } from "r-state-tree";
import { expect } from "vitest";
import type { DesktopSharingPreferences } from "../../src/contracts/desktop/desktop-sharing-data";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { makeDesktopSharingLive } from "../../src/layers/DesktopSharingLive";
import { DesktopConnectionStore } from "../../src/renderer/stores/DesktopConnectionStore";
import { openNetworkListener } from "../../src/server/NetworkListener";
import { DesktopSharing } from "../../src/services/electron/DesktopSharing";
import { createRendererStoreFixture } from "../app/renderer/renderer-store-fixture";
import { createTestClient } from "../app/renderer/test-client";
import { makeNetworkTestBackend } from "./fixtures/network-backend";
import { rawClient } from "./fixtures/network-client";

const origin = "https://laptop.tailnet.ts.net";
const host = "laptop.tailnet.ts.net";
const google = {
  clientId: "personal.apps.googleusercontent.com",
  allowedEmails: ["owner@gmail.com"],
};
/** What `tailscale serve` 1.104 adds for a device in the tailnet. */
const served = {
  "X-Forwarded-For": "100.101.102.103",
  "X-Forwarded-Host": host,
  "X-Forwarded-Proto": "https",
  "Tailscale-User-Login": "owner@example.com",
};
/** What `tailscale funnel` 1.104 adds for a visitor from the internet. */
const funneled = {
  "X-Forwarded-For": "203.0.113.9",
  "X-Forwarded-Host": host,
  "X-Forwarded-Proto": "https",
  "Tailscale-Funnel-Request": "?1",
};
const configuration = {
  homeDirectory: "/home/test",
  cakeChat: {
    agentDirectory: "/agent",
    location: cakeChatLocations.make({ homeDirectory: "/home/test", sessionDirectory: "/chat" }),
  },
};
const storage = Layer.merge(NodeFileSystem.layer, NodePath.layer);

const setup = Effect.fn("SharingWithoutSignInTest.setup")(function* (
  saved?: DesktopSharingPreferences,
) {
  const assets = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-without-sign-in-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const userData = join(assets, "user-data");
  const file = join(userData, "desktop-sharing.json");
  yield* Effect.promise(async () => {
    await mkdir(userData);
    await mkdir(join(assets, "assets"));
    await writeFile(join(assets, "index.html"), "<!doctype html><title>Private Cake</title>");
    if (saved) await writeFile(file, JSON.stringify({ version: 1, preferences: saved }));
  });
  const backend = yield* makeNetworkTestBackend();
  const start = Effect.fn("SharingWithoutSignInTest.start")(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    const built = yield* Layer.buildWithScope(
      makeDesktopSharingLive(configuration, assets, userData).pipe(Layer.provide(storage)),
      scope,
    ).pipe(Effect.provideContext(backend.context));
    return {
      sharing: Context.get(built, DesktopSharing),
      stop: () => Scope.close(scope, Exit.void),
    };
  });
  return {
    assets,
    backend,
    start,
    savedPreferences: () =>
      Effect.promise(async () => JSON.parse(await readFile(file, "utf8")).preferences),
  };
});

/** Exact bytes, since clients normalize headers. */
const get = (port: number, headers: Record<string, string>, before = "", path = "/") =>
  Effect.promise(
    () =>
      new Promise<number>((resolve, reject) => {
        const socket = connect(port, "127.0.0.1", () =>
          socket.write(
            `GET ${path} HTTP/1.1\r\nHost: ${headers.Host}\r\n${before}${Object.entries(headers)
              .filter(([name]) => name !== "Host")
              .map(([name, value]) => `${name}: ${value}\r\n`)
              .join("")}Connection: close\r\n\r\n`,
          ),
        );
        let text = "";
        socket.on("data", (data) => (text += data.toString()));
        socket.on("end", () => resolve(Number(text.slice(9, 12))));
        socket.on("error", reject);
      }),
  );
const upgrade = (port: number, headers: Record<string, string>, from: string | undefined) =>
  rawClient(`ws://127.0.0.1:${port}/rpc`, { headers, ...(from ? { origin: from } : {}) }).pipe(
    Effect.scoped,
    Effect.match({ onSuccess: () => "open", onFailure: (error) => error.message }),
  );
const refusedUpgrade = "Unexpected server response: 403";

/** Everything a public tunnel could send to a listener that expects `hostHeader`. */
const expectPublicRefused = Effect.fn("SharingWithoutSignInTest.expectPublicRefused")(function* (
  port: number,
  hostHeader: string,
  from: string | undefined,
) {
  const requests: Array<Record<string, string>> = [
    funneled,
    { ...served, "Tailscale-Funnel-Request": "?1" },
    { "Tailscale-Funnel-Request": "?1" },
    // Other tunnels name the visitor, after whatever the visitor claimed.
    { "X-Forwarded-For": "203.0.113.9" },
    { "X-Forwarded-For": "100.101.102.103, 203.0.113.9" },
    { "X-Forwarded-For": "100.101.102.103", "CF-Connecting-IP": "203.0.113.9" },
    { "X-Forwarded-Proto": "https" },
    { Forwarded: "for=203.0.113.9" },
  ];
  for (const headers of requests) {
    const sent = { Host: hostHeader, ...headers };
    expect(yield* get(port, sent), JSON.stringify(headers)).toBe(403);
    expect(yield* upgrade(port, sent, from), JSON.stringify(headers)).toBe(refusedUpgrade);
  }
  // Node drops headers past a count, and Go sends them in alphabetical order.
  expect(
    yield* get(port, { Host: hostHeader, ...served, ...funneled }, "A: \r\n".repeat(1100)),
  ).toBe(403);
});

it.live("without sign-in, an HTTPS address serves the tailnet and never the internet", () =>
  Effect.gen(function* () {
    // Saved before this rule existed, and running when Cake restarts itself to update.
    const f = yield* setup({ bind: "127.0.0.1", port: 0, publicOrigin: origin });
    const { sharing } = yield* f.start();
    yield* sharing.resume({ port: 0, sessions: [] });
    const state = yield* sharing.changes().pipe(Stream.runHead);
    assert.ok(state._tag === "Some" && state.value.status === "serving");
    const { port } = state.value;
    yield* expectPublicRefused(port, host, origin);
    // Nothing vouches for a request that names no sender.
    expect(yield* get(port, { Host: host })).toBe(403);

    expect(yield* get(port, { Host: host, ...served })).toBe(200);
    expect(
      yield* get(port, { Host: host, ...served, "X-Forwarded-For": "fd7a:115c:a1e0::1234" }),
    ).toBe(200);
    const socket = yield* rawClient(`ws://127.0.0.1:${port}/rpc`, {
      headers: { Host: host, ...served },
      origin,
    });
    socket.ws.send(JSON.stringify({ _tag: "Ping" }));
    expect(yield* Queue.take(socket.messages)).toEqual({ _tag: "Pong" });
  }).pipe(Effect.scoped),
);

it.live("without sign-in, a direct address serves this network and never a tunnel", () =>
  Effect.gen(function* () {
    const { sharing } = yield* (yield* setup()).start();
    const { port, editorPort } = yield* sharing.configure({
      enabled: true,
      bind: "127.0.0.1",
      port: 0,
    });
    const direct = `127.0.0.1:${port}`;
    yield* expectPublicRefused(port, direct, `http://${direct}`);
    expect(yield* get(port, { Host: direct })).toBe(200);
    expect(yield* upgrade(port, { Host: direct }, `http://${direct}`)).toBe("open");
    // The editor has its own port.
    assert.ok(editorPort);
    const editor = `127.0.0.1:${editorPort}`;
    yield* expectPublicRefused(editorPort, editor, `http://${editor}`);
  }).pipe(Effect.scoped),
);

it.live("the headless server refuses the internet, and Funnel even behind a trusted proxy", () =>
  Effect.gen(function* () {
    const { assets, backend } = yield* setup();
    const open = Effect.fn(function* (proxyAuthenticates: boolean) {
      const listener = yield* openNetworkListener(
        {
          port: 0,
          browserAssetsDirectory: assets,
          allowedHosts: [host],
          allowedOrigins: [origin],
          // Native clients send no Origin.
          allowMissingOrigin: true,
          proxyAuthenticates,
        },
        configuration,
      ).pipe(Effect.provideContext(backend.context));
      assert.equal(listener.address._tag, "InetAddressV4");
      return listener.address.port;
    });
    const port = yield* open(false);
    yield* expectPublicRefused(port, host, undefined);
    expect(yield* upgrade(port, { Host: host, ...served }, undefined)).toBe("open");

    const trusting = yield* open(true);
    expect(yield* get(trusting, { Host: host, "X-Forwarded-For": "203.0.113.9" })).toBe(200);
    expect(yield* get(trusting, { Host: host, ...funneled })).toBe(403);
    expect(yield* upgrade(trusting, { Host: host, ...funneled }, origin)).toBe(refusedUpgrade);
  }).pipe(Effect.scoped),
);

it.live("an agent can switch sharing off and on, but not weaken the owner's sign-in", () =>
  Effect.gen(function* () {
    const reserved = yield* Effect.scoped(
      Effect.gen(function* () {
        const { sharing } = yield* (yield* setup()).start();
        return (yield* sharing.configure({ enabled: true, bind: "127.0.0.1", port: 0 })).port;
      }),
    );
    const saved = { bind: "127.0.0.1", port: reserved, publicOrigin: origin, google };
    const f = yield* setup(saved);
    const { sharing } = yield* f.start();
    // The agent's tool as it runs in the window, on the real listener.
    const boundary = {
      desktopHost: { current: async () => ({ kind: "local" as const }) },
      desktopSharing: {
        configure: (input: Parameters<typeof sharing.configure>[0]) =>
          Effect.runPromise(sharing.configure(input)),
      },
    };
    const connection = mount(
      createStore(DesktopConnectionStore, {
        host: { kind: "local" },
        client: () => createTestClient(boundary),
        connect: async () => {},
      }),
    );
    const window = createRendererStoreFixture({ client: boundary, desktopConnection: connection });
    const store = window.root.settingsStore.desktopSharing;
    const initial = yield* sharing.changes().pipe(Stream.runHead);
    assert.ok(initial._tag === "Some");
    store.apply(initial.value);
    const call = (input: Record<string, unknown>) =>
      Effect.promise(() =>
        window.root.applicationControlStore
          .invoke({
            name: "settings.desktop.sharing",
            arguments: JSON.parse(JSON.stringify(input)),
          })
          .then(
            () => "ok",
            (error: Error) => error.message,
          ),
      );
    const connectionOnly = { bind: "127.0.0.1", port: reserved };
    const weaker = [
      { ...connectionOnly, publicOrigin: origin },
      connectionOnly,
      { ...saved, google: { ...google, allowedEmails: ["owner@gmail.com", "guest@gmail.com"] } },
      { ...saved, google: { ...google, clientId: "other.apps.googleusercontent.com" } },
    ];
    expect(yield* call({ ...saved, enabled: true })).toBe("ok");
    expect(yield* get(reserved, { Host: host })).toBe(303);
    for (const preferences of weaker) {
      // Switching off never fails, and never takes the sign-in along.
      expect(yield* call({ ...preferences, enabled: false })).toBe("ok");
      expect(store.state?.status).toBe("disabled");
      expect(yield* f.savedPreferences()).toEqual(saved);
      expect(yield* call({ ...preferences, enabled: true })).toMatch(/Only the owner .* Settings/);
      expect(store.state?.status).toBe("disabled");
      expect(store.confirming).toBeUndefined();
      expect(yield* f.savedPreferences()).toEqual(saved);
    }
    expect(yield* call({ ...saved, enabled: true })).toBe("ok");
    expect(yield* get(reserved, { Host: host })).toBe(303);
    yield* sharing.configure({ ...saved, enabled: false });
  }).pipe(Effect.scoped),
);

it.live("the host itself accepts weaker sign-in only with the owner's confirmation", () =>
  Effect.gen(function* () {
    const unprotected = { bind: "127.0.0.1", port: 0, publicOrigin: origin };
    const f = yield* setup({ ...unprotected, port: 4999, google });
    const { sharing } = yield* f.start();
    const refused = [
      sharing.updatePreferences(unprotected),
      sharing.updatePreferences({
        ...unprotected,
        google: { ...google, allowedEmails: ["guest@gmail.com"] },
      }),
      sharing.configure({ ...unprotected, enabled: true }),
    ];
    for (const attempt of refused)
      expect((yield* attempt.pipe(Effect.flip)).message).toContain("Only the owner");
    expect(yield* f.savedPreferences()).toMatchObject({ google });

    yield* sharing.updatePreferences({ ...unprotected, ownerConfirmed: true });
    expect(yield* f.savedPreferences()).toEqual(unprotected);
    // Settings saved without sign-in before this rule existed need it too.
    expect(
      (yield* sharing.configure({ ...unprotected, enabled: true }).pipe(Effect.flip)).message,
    ).toContain("Only the owner");
    const { port } = yield* sharing.configure({
      ...unprotected,
      enabled: true,
      ownerConfirmed: true,
    });
    // Confirmed or not, the internet stays out.
    expect(yield* get(port, { Host: host, ...funneled })).toBe(403);
    expect(yield* get(port, { Host: host, ...served })).toBe(200);
  }).pipe(Effect.scoped),
);
