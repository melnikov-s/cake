import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import type { DesktopSharingRequest } from "../../../src/contracts/desktop/desktop-sharing-data";
import * as cakeChatLocations from "../../../src/domain/cake-chats/cakeChatLocations";
import { makeDesktopSharingLive } from "../../../src/layers/DesktopSharingLive";
import { DesktopSharing } from "../../../src/services/electron/DesktopSharing";
import { makeNetworkTestBackend } from "./network-backend";
import { connectClient, rawClient } from "./network-client";

export const iPhone =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
export const mac =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
export const historyFile = "remote-access-sign-ins.json";

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        address && typeof address === "object"
          ? resolve(address.port)
          : reject(new Error("Expected TCP address")),
      );
    });
  });

/** Desktop sharing with its real listener and files. Only Google's token check is replaced. */
export const signedInSharing = Effect.fn("SignedInSharing.setup")(function* ({
  origin = "https://laptop.tailnet.ts.net",
  assets,
  backend: backendOptions,
}: {
  readonly origin?: string;
  /** Built browser assets. Otherwise an empty page. */
  readonly assets?: string;
  readonly backend?: Parameters<typeof makeNetworkTestBackend>[0];
} = {}) {
  const host = new URL(origin).host;
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-signed-in-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  yield* Effect.promise(() => mkdir(join(directory, "assets")));
  yield* Effect.promise(() =>
    writeFile(join(directory, "index.html"), "<!doctype html><title>Private Cake</title>"),
  );
  const userData = join(directory, "user-data");
  const backend = yield* makeNetworkTestBackend(backendOptions);
  const port = yield* Effect.promise(freePort);
  const input: DesktopSharingRequest = {
    ownerConfirmed: true,
    enabled: true,
    bind: "127.0.0.1",
    port,
    publicOrigin: origin,
    google: {
      clientId: "test.apps.googleusercontent.com",
      allowedEmails: ["owner@gmail.com"],
    },
  };
  const lifetime = yield* Effect.scope;
  /** One run of Cake with the same saved data. */
  const start = Effect.fn("SignedInSharing.start")(function* () {
    const scope = yield* Scope.fork(lifetime);
    const context = yield* Layer.buildWithScope(
      makeDesktopSharingLive(
        {
          homeDirectory: directory,
          cakeChat: {
            agentDirectory: directory,
            location: cakeChatLocations.make({
              homeDirectory: directory,
              sessionDirectory: directory,
            }),
          },
        },
        assets ?? directory,
        userData,
        async (credential) => {
          if (credential === "forged") throw new Error("Invalid signature");
          return JSON.parse(credential);
        },
      ).pipe(Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
      scope,
    ).pipe(Effect.provideContext(backend.context));
    const sharing = Context.get(context, DesktopSharing);
    return { sharing, quit: () => Scope.close(scope, Exit.void) };
  });

  const send = (
    path: string,
    headers: Record<string, string> = {},
    body?: string,
  ): Effect.Effect<{ status: number; body: string; cookies: string[] }> =>
    Effect.callback((resume) => {
      const request = httpRequest(
        {
          hostname: "127.0.0.1",
          port,
          path,
          method: body === undefined ? "GET" : "POST",
          headers: { Host: host, ...headers },
        },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (data: string) => (text += data));
          response.on("end", () =>
            resume(
              Effect.succeed({
                status: response.statusCode ?? 0,
                body: text,
                cookies: response.headers["set-cookie"] ?? [],
              }),
            ),
          );
        },
      );
      request.on("error", (error) => resume(Effect.die(error)));
      request.end(body);
    });
  const attempt = Effect.fn("SignedInSharing.attempt")(function* (
    userAgent: string,
    { email = "owner@gmail.com", credential }: { email?: string; credential?: string } = {},
  ) {
    const login = yield* send("/auth/login");
    const nonce = /data-nonce="([\w-]+)"/.exec(login.body)?.[1];
    const state = login.cookies.find((value) => value.startsWith("__Host-cake-login="));
    assert.ok(nonce && state);
    const reply = yield* send(
      "/auth/google/callback",
      {
        Origin: "null",
        "User-Agent": userAgent,
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: `${state.split(";")[0]}; g_csrf_token=csrf`,
      },
      new URLSearchParams({
        credential:
          credential ?? JSON.stringify({ sub: email, email, email_verified: true, nonce }),
        g_csrf_token: "csrf",
      }).toString(),
    );
    const cookie = reply.cookies
      .find((value) => value.startsWith("__Host-cake-session="))
      ?.split(";")[0];
    return { ...reply, cookie };
  });
  const signIn = Effect.fn("SignedInSharing.signIn")(function* (userAgent: string) {
    const { cookie } = yield* attempt(userAgent);
    assert.ok(cookie);
    return cookie;
  });
  const url = `ws://127.0.0.1:${port}/rpc`;
  return {
    port,
    input,
    userData,
    start,
    send,
    attempt,
    signIn,
    connect: (cookie: string) => connectClient(url, origin, { Host: host, Cookie: cookie }),
    socket: (cookie?: string) =>
      rawClient(url, { origin, headers: { Host: host, ...(cookie ? { Cookie: cookie } : {}) } }),
    status: (cookie: string) =>
      send("/auth/session", { Cookie: cookie }).pipe(Effect.map(({ status }) => status)),
    saved: () => Effect.promise(() => readFile(join(userData, historyFile), "utf8")),
  };
});
