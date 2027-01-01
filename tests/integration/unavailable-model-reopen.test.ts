import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Effect, Layer, Logger, ManagedRuntime, Schema, Stream } from "effect";
import { expect, it, vi } from "vitest";
import { makeBackendLive } from "../../src/backend/BackendLive";
import { resolveCakePaths } from "../../src/config/CakePaths";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { RendererConnection } from "../../src/ipc/protocol/RendererConnectionMiddleware";
import { makeConversationHandlers } from "../../src/ipc/server/ConversationHandlers";
import { modelHandlers } from "../../src/ipc/server/ModelHandlers";
import { sessionChatHandlers } from "../../src/ipc/server/SessionChatHandlers";
import { RootProjection } from "../../src/renderer/models/RootProjection";
import { createModelObserver } from "../../src/renderer/observers";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { observerClient, observerRuntime } from "../app/renderer/observers/observer-test-runtime";

const model = (id: string) => ({
  id,
  name: id,
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32_000,
  maxTokens: 1_024,
});

/** Cake logs each time it builds a session's runtime, whether that succeeds or not. */
const isStart = Schema.is(
  Schema.Struct({
    phase: Schema.Literal("session-runtime-construct"),
    status: Schema.Literal("started"),
  }),
);

/** The production backend with one saved session whose model is gone, open in one window. */
async function openChat() {
  const home = await mkdtemp(join(tmpdir(), "cake-unavailable-model-"));
  const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
  const project = join(home, "project");
  vi.stubEnv("PI_CODING_AGENT_DIR", paths.piAgent);
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "");
  for (const directory of [project, paths.state, paths.piAgent])
    await mkdir(directory, { recursive: true });
  const offerModels = (...ids: string[]) =>
    writeFile(
      join(paths.piAgent, "models.json"),
      JSON.stringify({
        providers: {
          openai: {
            baseUrl: "http://127.0.0.1:9/v1",
            apiKey: "test",
            api: "openai-completions",
            models: ids.map(model),
          },
        },
      }),
    );
  await offerModels("present");
  const timestamp = new Date(0).toISOString();
  await writeFile(
    join(paths.state, "application.json"),
    JSON.stringify({
      version: 7,
      data: {
        ...defaultApplicationState(),
        projects: [{ path: project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp }],
      },
    }),
  );
  const saved = SessionManager.create(
    project,
    cakeWorkspaceSessionDirectory(project, paths.piSessions),
  );
  saved.appendModelChange("openai", "retired");
  saved.appendThinkingLevelChange("off");
  saved.appendMessage({ role: "user", content: "Saved question", timestamp: 1 });
  saved.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "Saved answer" }],
    api: "openai-completions",
    provider: "openai",
    model: "retired",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 2,
  });
  const sessionId = saved.getSessionId();

  // No model catalog arrives from the network during a test.
  vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
  let starts = 0;
  const options = { paths, homeDirectory: home };
  const backend = ManagedRuntime.make(
    makeBackendLive(options, () => Layer.empty).pipe(
      Layer.provideMerge(
        Logger.layer([
          Logger.make(({ message }) => {
            const [event, details] = [message].flat();
            if (event === "Cake startup" && isStart(details)) starts += 1;
          }),
        ]),
      ),
      Layer.provideMerge(
        Layer.succeed(RendererConnection, { connectionId: 1, correlationId: "test" }),
      ),
    ),
  );
  const services = await backend.context();
  const handlers = makeConversationHandlers(cakeChatLocations.configuration(options));
  const projection = RootProjection.create();
  const conversation = projection.projectConversation(sessionId, project);
  const release = conversation.retainTranscript();
  const observer = createModelObserver(
    observerRuntime(
      observerClient({
        projects: { observeCatalog: () => Stream.never },
        discussionSessions: { observeCatalog: () => Stream.never },
        subagents: { observeMetadata: () => Stream.never },
        scheduledMessages: { observe: () => Stream.never },
        conversations: {
          observe: (target) =>
            handlers["conversations.observe"](target).pipe(Stream.provideContext(services)),
          observeLifecycle: (target) =>
            handlers["conversations.observeLifecycle"](target).pipe(
              Stream.provideContext(services),
            ),
        },
      }),
    ),
  );
  observer.sync({
    projects: projection.projects,
    sessionCatalog: projection.sessionCatalog,
    cakeChatCatalog: projection.cakeChatCatalog,
    cakeChatCatalogQueries: [],
    projectSessions: [
      {
        target: { sessionId, workingDirectory: project },
        conversation,
        discussions: projection.discussionCatalog(sessionId),
        subagents: projection.subagentCatalog(sessionId),
        schedules: projection.scheduledMessageCatalog(sessionId),
      },
    ],
    cakeChats: [],
  });
  return {
    sessionId,
    conversation,
    offerModels,
    starts: () => starts,
    backend,
    async [Symbol.asyncDispose]() {
      observer.stop();
      release();
      await backend.dispose();
      await rm(home, { recursive: true, force: true });
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    },
  };
}

type Chat = Awaited<ReturnType<typeof openChat>>;

const reportsUnavailable = ({ conversation }: Chat) =>
  vi.waitFor(
    () => {
      expect(conversation.observationError).toMatch(/openai\/retired is unavailable/);
      expect(conversation.lifecycleError).toMatch(/openai\/retired is unavailable/);
    },
    { timeout: 20_000, interval: 20 },
  );
const isOpen = ({ conversation }: Chat, modelId: string) =>
  vi.waitFor(
    () => {
      expect(conversation.readyForCommands).toBe(true);
      expect(conversation.historyOnly).toBe(false);
      expect(conversation.observationError).toBeUndefined();
      expect(conversation.lifecycleError).toBeUndefined();
      expect(conversation.model?.name).toBe(modelId);
    },
    { timeout: 20_000, interval: 20 },
  );

it("does not start a chat again while its model stays unavailable, and opens it once the model is back", async () => {
  await using chat = await openChat();
  await reportsUnavailable(chat);
  expect(JSON.stringify(chat.conversation.uiParts)).toContain("Saved answer");
  // The transcript and the activity of the chat each ask once, at most.
  const starts = chat.starts();
  expect(starts).toBeGreaterThan(0);
  expect(starts).toBeLessThanOrEqual(2);
  // test-time: process — A repeated start of the real session would follow within 250 ms.
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect(chat.starts()).toBe(starts);
  await reportsUnavailable(chat);

  await chat.offerModels("present", "retired");
  await chat.backend.runPromise(modelHandlers["models.list"]());
  await isOpen(chat, "retired");
  expect(chat.starts()).toBeLessThanOrEqual(starts + 2);
}, 60_000);

it("opens a chat with an unavailable model when the user chooses another one", async () => {
  await using chat = await openChat();
  await reportsUnavailable(chat);
  await chat.backend.runPromise(
    sessionChatHandlers["sessionChats.applyConfiguration"]({
      sessionId: chat.sessionId,
      configuration: {
        provider: "openai",
        modelId: "present",
        thinkingLevel: "off",
        fastMode: false,
      },
    }).pipe(Effect.scoped),
  );
  await isOpen(chat, "present");
}, 60_000);
