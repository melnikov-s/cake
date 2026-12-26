import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { Effect, Layer } from "effect";
import { vi } from "vitest";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import * as cakeChatLocations from "../../../src/domain/cake-chats/cakeChatLocations";
import { openNetworkListener } from "../../../src/server/NetworkListener";
import { makeGoogleRemoteAccess } from "../../../src/services/remote-access/GoogleRemoteAccess";
import { asked, projectChatId, replied, seedPermanentChat } from "../../helpers/permanentChat";
import { httpsProxy } from "./https-proxy";

const todoId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** An OpenAI-compatible provider: each prompt streams its first words, and ends when released. */
async function scriptedModel() {
  const held = new Set<() => void>();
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
      response.write(chunk({ role: "assistant", content: `Answering ${question}` }));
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
export const remoteBrowser = Effect.fn("RemoteBrowser.open")(function* () {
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
    await Promise.all(
      [project, paths.state, paths.piAgent].map((path) => mkdir(path, { recursive: true })),
    );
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
      title: `To-do ${index}`,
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
        replied(`Earlier answer ${turn}`, turn * 2 + 2),
      ]),
      { project },
    );
  });

  const proxy = yield* acquire(httpsProxy, (value) => value.close());
  const options = { paths, homeDirectory: home };
  const context = yield* Layer.build(makeBackendLive(options, () => Layer.empty));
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
    makeGoogleRemoteAccess({
      clientId: "test.apps.googleusercontent.com",
      origin: proxy.origin,
      allowedEmails: ["owner@example.com"],
      verifyIdentity: async (credential) => JSON.parse(credential),
      bindAccount: async () => {},
    }),
  ).pipe(Effect.provideContext(context));
  assert.equal(listener.address._tag, "InetAddressV4");
  proxy.route(listener.address.port);
  const browser = yield* acquire(
    () =>
      chromium.launch({
        channel: "chromium-headless-shell",
        args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
      }),
    (value) => value.close(),
  );

  /** A new tab in a new browser profile. `prepare` runs before Cake's page loads. */
  const open = async (
    device: Parameters<typeof browser.newContext>[0],
    prepare?: (page: Page) => Promise<void>,
  ) => {
    const profile = await browser.newContext({ ...device, ignoreHTTPSErrors: true });
    const page = await profile.newPage();
    page.setDefaultTimeout(20_000);
    await page.route("https://accounts.google.com/gsi/client", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `
          const { client_id, login_uri, nonce } = document.querySelector("#g_id_onload").dataset;
          const button = document.createElement("button");
          button.textContent = "Sign in with Google";
          button.onclick = () => {
            document.cookie = "g_csrf_token=csrf; path=/; secure; samesite=none";
            const form = document.createElement("form");
            form.method = "post";
            form.action = login_uri;
            const credential = JSON.stringify({
              sub: "subject", email: "owner@example.com", email_verified: true, nonce,
            });
            for (const [name, value] of Object.entries({ credential, g_csrf_token: "csrf" })) {
              const input = document.createElement("input");
              Object.assign(input, { type: "hidden", name, value });
              form.append(input);
            }
            document.body.append(form);
            form.submit();
          };
          document.querySelector(".g_id_signin").append(button);`,
      }),
    );
    await prepare?.(page);
    await page.goto(proxy.origin);
    await page.getByRole("button", { name: "Sign in with Google" }).click();
    return page;
  };
  return { open, model, project, projectChatId: projectChatId(project) };
});
