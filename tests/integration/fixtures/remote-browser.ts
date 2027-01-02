import { DatabaseSync } from "node:sqlite";
import { makeCakeChatHandlers } from "../../../src/ipc/server/CakeChatHandlers";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, webkit, type Page } from "@playwright/test";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import { vi } from "vitest";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import * as cakeChatLocations from "../../../src/domain/cake-chats/cakeChatLocations";
import { RendererConnection } from "../../../src/ipc/protocol/RendererConnectionMiddleware";
import { openRecipient } from "../../../src/domain/conversations/messageDelivery";
import { openNetworkListener } from "../../../src/server/NetworkListener";
import type { Dictation } from "../../../src/services/dictation/Dictation";
import { asked, projectChatId, replied, seedPermanentChat } from "../../helpers/permanentChat";
import type { RemoteAccess } from "../../../src/services/remote-access/RemoteAccess";
import { httpsProxy } from "./https-proxy";
import type { PhoneNetwork } from "./phone-network";
import { testRemoteAccess } from "./sign-ins";

const todoId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** An OpenAI-compatible provider: each prompt streams its first words, and ends when released. */
async function scriptedModel() {
  const held = new Set<() => void>();
  const questions: string[] = [];
  const requests: string[] = [];
  let holding = false;
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      const chunk = (delta: object, finish: string | null = null) =>
        `data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", model: "test", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" });
      const question = /Question (\w+)(?![\s\S]*Question \w+)/.exec(body)?.[1] ?? "none";
      // Cake also asks the model to title a side chat, at a time of its own.
      if (!body.includes("Title this side chat")) {
        questions.push(question);
        requests.push(body);
      }
      response.write(chunk({ role: "assistant", content: `Answering ${question}` }));
      // "long3" answers with numbered words over three seconds.
      const seconds = Number(/^long(\d+)/.exec(question)?.[1] ?? 0);
      if (seconds) {
        let word = 0;
        // test-time: process — Stream words at a known rate to the remote browser over the real network.
        const timer = setInterval(() => {
          if (word === seconds * 40) {
            clearInterval(timer);
            response.end(
              `${chunk({ content: ` Done ${question}.` })}${chunk({}, "stop")}data: [DONE]\n\n`,
            );
          } else response.write(chunk({ content: ` ${question}w${word++}` }));
        }, 25);
        return;
      }
      const finish = () =>
        response.end(
          `${chunk({ content: `. Done ${question}.` })}${chunk({}, "stop")}data: [DONE]\n\n`,
        );
      if (holding) held.add(finish);
      else finish();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    /** What each chat request asked last. */
    questions,
    requests,
    hold: () => {
      holding = true;
    },
    release: () => {
      holding = false;
      for (const finish of held) finish();
      held.clear();
    },
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

const acquire = <A>(open: () => Promise<A>, close: (value: A) => Promise<unknown>) =>
  Effect.acquireRelease(Effect.promise(open), (value) => Effect.promise(() => close(value)));

/**
 * The production backend with a long Project Chat, behind an HTTPS proxy that requires Google
 * sign-in. Only the model and Google are scripted.
 */
export const remoteBrowser = Effect.fn("RemoteBrowser.open")(function* (
  setup: {
    readonly network?: PhoneNetwork;
    readonly engine?: "chromium" | "webkit";
    readonly earlierAnswer?: (turn: number) => string;
    readonly todoTitle?: (index: number) => string;
    /** What the desktop app adds to the backend. */
    readonly dictation?: Layer.Layer<Dictation>;
    /** A WAV file that Chromium plays as the microphone, once from each start. */
    readonly microphone?: string;
  } = {},
) {
  const home = yield* acquire(
    () => mkdtemp(join(tmpdir(), "cake-remote-browser-")),
    (path) => rm(path, { recursive: true, force: true }),
  );
  const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
  const project = join(home, "project");
  const model = yield* acquire(scriptedModel, (value) => value.close());
  const preset = {
    id: "00000000-0000-4000-8000-0000000000a1",
    name: "Test model",
    provider: "openai",
    modelId: "test",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  yield* Effect.promise(async () => {
    vi.stubEnv("PI_CODING_AGENT_DIR", paths.piAgent);
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "");
    for (const directory of [project, paths.state, paths.piAgent])
      await mkdir(directory, { recursive: true });
    await writeFile(
      join(paths.piAgent, "models.json"),
      JSON.stringify({
        providers: {
          openai: {
            baseUrl: model.baseUrl,
            apiKey: "test",
            api: "openai-completions",
            models: [
              {
                id: preset.modelId,
                name: preset.name,
                reasoning: false,
                input: ["text"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 1_000_000,
                maxTokens: 1_024,
              },
            ],
          },
        },
      }),
    );
    const timestamp = new Date(0).toISOString();
    const registered = {
      path: project,
      name: "Project",
      addedAt: timestamp,
      lastOpenedAt: timestamp,
    };
    const items = Array.from({ length: 40 }, (_, index) => ({
      id: todoId(index),
      title: setup.todoTitle?.(index) ?? `To-do ${index}`,
      description: "",
      status: "",
      state: "open" as const,
      revision: 0,
      associations: [],
    }));
    await writeFile(
      join(paths.state, "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          projects: [{ ...registered, todos: { ...emptyProjectTodos(), items } }],
          modelPresets: [preset],
          defaultModelPresetId: preset.id,
          utilityModel: {
            provider: preset.provider,
            modelId: preset.modelId,
            thinkingLevel: "off",
          },
        },
      }),
    );
    const turns = Array.from({ length: 300 }, (_, index) => index);
    await seedPermanentChat(
      home,
      turns.flatMap((turn) => [
        asked(
          `Earlier question ${turn}`,
          turn * 2 + 1,
          turn % 2 ? { todoId: todoId(turn % 40) } : { topic: `Topic ${turn}` },
        ),
        replied(setup.earlierAnswer?.(turn) ?? `Earlier answer ${turn}`, turn * 2 + 2),
      ]),
      { project },
    );
  });

  const proxy = yield* acquire(
    () => httpsProxy(setup.network ? { network: setup.network } : {}),
    (value) => value.close(),
  );
  const options = { paths, homeDirectory: home };
  let signedIn: RemoteAccess["sessions"] = () => [];
  let resumed: ReturnType<RemoteAccess["sessions"]> = [];
  const start = Effect.fnUntraced(function* () {
    const context = yield* Layer.build(
      setup.dictation
        ? makeBackendLive(options, () => setup.dictation!)
        : makeBackendLive(options, () => Layer.empty),
    );
    const { auth } = yield* testRemoteAccess({
      origin: proxy.origin,
      google: {
        clientId: "test.apps.googleusercontent.com",
        allowedEmails: ["owner@example.com", "guest@example.com"],
        verifyIdentity: async (credential) => JSON.parse(credential),
        bindAccount: async () => {},
      },
      sessions: resumed,
    });
    signedIn = auth.sessions;
    const listener = yield* openNetworkListener(
      {
        port: 0,
        bind: "127.0.0.1",
        browserAssetsDirectory: resolve("out/browser"),
        allowedHosts: [new URL(proxy.origin).host],
        allowedOrigins: [proxy.origin],
      },
      { homeDirectory: home, cakeChat: cakeChatLocations.configuration(options) },
      undefined,
      auth,
    ).pipe(Effect.provideContext(context));
    assert.equal(listener.address._tag, "InetAddressV4");
    proxy.route(listener.address.port);
    return context;
  });
  const lifetime = yield* Effect.scope;
  const boot = Effect.gen(function* () {
    const scope = yield* Scope.fork(lifetime);
    return { scope, context: yield* start().pipe(Scope.provide(scope)) };
  });
  let backend = yield* boot;
  const browser = yield* acquire(
    () =>
      setup.engine === "webkit"
        ? webkit.launch()
        : chromium.launch({
            channel: "chromium-headless-shell",
            args: [
              "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
              ...(setup.microphone
                ? [
                    // Allows the microphone. Headless Chromium has no other way to ask.
                    "--use-fake-ui-for-media-stream",
                    "--use-fake-device-for-media-stream",
                    `--use-file-for-fake-audio-capture=${setup.microphone}%noloop`,
                    // The speakers of a Mac with its lid closed do not advance the audio clock.
                    "--disable-audio-output",
                  ]
                : []),
            ],
          }),
    (value) => value.close(),
  );

  /** A new tab in a new browser profile. `prepare` runs before Cake's page loads. */
  const open = async (
    device: Parameters<typeof browser.newContext>[0],
    prepare?: (page: Page) => Promise<void>,
  ) => {
    const profile = await browser.newContext({ ...device, ignoreHTTPSErrors: true });
    profile.setDefaultTimeout(20_000);
    const page = await profile.newPage();
    await profile.route("https://accounts.google.com/gsi/client", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `
          const { client_id, login_uri, nonce } = document.querySelector("#g_id_onload").dataset;
          const signIn = (label, email) => {
          const button = document.createElement("button");
          button.textContent = label;
          button.onclick = () => {
            document.cookie = "g_csrf_token=csrf; path=/; secure; samesite=none";
            const form = document.createElement("form");
            form.method = "post";
            form.action = login_uri;
            const credential = JSON.stringify({
              sub: email, email, email_verified: true, nonce,
            });
            for (const [name, value] of Object.entries({ credential, g_csrf_token: "csrf" })) {
              const input = document.createElement("input");
              Object.assign(input, { type: "hidden", name, value });
              form.append(input);
            }
            document.body.append(form);
            form.submit();
          };
          document.querySelector(".g_id_signin").append(button);
          };
          signIn("Sign in with Google", "owner@example.com");
          signIn("Use another account", "guest@example.com");`,
      }),
    );
    await prepare?.(page);
    await page.goto(proxy.origin);
    await page.getByRole("button", { name: "Sign in with Google" }).click();
    // The click can return before WebKit has begun to send the form. A caller that opens another
    // address then would cancel the sign-in.
    await page.waitForURL(({ pathname }) => !pathname.startsWith("/auth/"), {
      waitUntil: "commit",
    });
    return page;
  };
  /** Another tab, or an app that was closed and is opened again: it has no sessionStorage. */
  const openAgain = async (page: Page) => {
    const next = await page.context().newPage();
    await next.goto(proxy.origin);
    return next;
  };
  type Backend = typeof backend.context extends Context.Context<infer Services> ? Services : never;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  return {
    origin: proxy.origin,
    open,
    openAgain,
    model,
    project,
    projectChatId: projectChatId(project),
    /** What the server has of a chat, as its views receive it. */
    transcript: (sessionId: string) =>
      run(
        Effect.gen(function* () {
          const handle = yield* openRecipient(sessionId);
          const { parts } = yield* handle.snapshot();
          return parts.flatMap((part) =>
            part.kind === "text" ? [{ role: part.role, text: part.text.trim() }] : [],
          );
        }).pipe(Effect.scoped, Effect.provideContext(backend.context)),
      ),
    /** The entry of the last user message, which an edit names. */
    lastUserEntry: (sessionId: string) =>
      run(
        Effect.gen(function* () {
          const handle = yield* openRecipient(sessionId);
          const { parts } = yield* handle.snapshot();
          const last = parts.findLast((part) => part.kind === "text" && part.role === "user");
          assert.ok(last?.kind === "text" && last.entryId);
          return last.entryId;
        }).pipe(Effect.scoped, Effect.provideContext(backend.context)),
      ),
    /** Runs a request as its handler does for a connected window. */
    request: <A, E>(effect: Effect.Effect<A, E, Backend | RendererConnection | Scope.Scope>) =>
      run(
        effect.pipe(
          Effect.scoped,
          Effect.provideContext(
            Context.add(backend.context, RendererConnection, {
              connectionId: 1,
              correlationId: "test",
            }),
          ),
        ),
      ),
    cakeChats: makeCakeChatHandlers(cakeChatLocations.configuration(options)),
    /** Everything the server recorded about the messages it took in. */
    recordedDeliveries: () => {
      const database = new DatabaseSync(join(paths.state, "delivered-messages.sqlite"));
      const rows = JSON.stringify(database.prepare("SELECT * FROM messages").all());
      database.close();
      return rows;
    },
    /** As if Cake had stopped between accepting its messages and recording them. */
    forgetDeliveries: () => {
      const database = new DatabaseSync(join(paths.state, "delivered-messages.sqlite"));
      database.exec("DELETE FROM messages");
      database.close();
    },
    /** Force a full history replay on the next boot, without removing dialogue or tombstones. */
    resetMemoryCheckpoint: (sessionId: string) => {
      const db = new DatabaseSync(join(paths.state, "chat-memory.sqlite"));
      try {
        assert.equal(
          db
            .prepare(
              "UPDATE project_sources SET checkpoint='',fingerprint='',status='unknown' WHERE session_id=?",
            )
            .run(sessionId).changes,
          1,
        );
      } finally {
        db.close();
      }
    },
    /** Changes the saved session families of a stopped server, to what an earlier Cake saved. */
    editFamilies: (
      change: (document: {
        sessionPurposes: {
          sessionId: string;
          subject?: { mode?: string };
          focusExited?: boolean;
        }[];
      }) => void,
    ) => {
      const saved = JSON.parse(readFileSync(paths.sessionFamilies, "utf8"));
      assert.equal(saved.journal, undefined);
      change(saved.data);
      writeFileSync(paths.sessionFamilies, JSON.stringify(saved));
    },
    /**
     * Stops the backend. The returned function starts it again on the same data. Browsers stay
     * signed in over an `update`, as in a real one.
     */
    stop: async (reason?: "update") => {
      resumed = reason === "update" ? signedIn() : [];
      await run(Scope.close(backend.scope, Exit.void));
      return async () => {
        backend = await run(boot);
      };
    },
  };
});
