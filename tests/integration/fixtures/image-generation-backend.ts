import { observedSnapshot } from "../../helpers/observed-snapshot";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Cause, Effect, Layer, Schedule } from "effect";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../../src/contracts/application/application-data";
import type { JsonObject } from "../../../src/contracts/serialization/json-contract";
import * as agentControl from "../../../src/domain/application/agentControl";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { acquireAvailable } from "../../../src/domain/cake-chats/cakeChatTargets";
import { openRecipient } from "../../../src/domain/conversations/messageDelivery";
import { updateNonChatModelPreference } from "../../../src/domain/model-preferences/non-chat-model-preferences";
import { WorkspaceFiles } from "../../../src/services/filesystem/WorkspaceFiles";
import type { CakeSessionHandle } from "../../../src/services/integrations/CakeSessionRuntimes";
import { IntegrationRegistry } from "../../../src/services/integrations/IntegrationRegistry";
import { IntegrationPlugins } from "../../../src/services/integrations/plugins/IntegrationPlugins";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import {
  fixtureCakeCall,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "../../electron/fixtures/fixture-model";
import { pi } from "../../fixtures/integration-acceptance";
import { fixtureImage, nonChatProviderSource } from "../../fixtures/non-chat-provider";
import { installFakeClaude } from "../../helpers/fakeClaude";
import { codexAccount, installFakeCodex } from "../../helpers/fakeCodex";

// The production backend with its shipped integrations and real stores. Claude, Codex and the
// image provider of Pi are fakes: nothing here can reach a real one.
const { CAKE_HOME: home, CAKE_FAKE_CLAUDE_PROGRAM: helper, CAKE_FAKE_CODEX_PROGRAM } = process.env;
assert.ok(home && helper && CAKE_FAKE_CODEX_PROGRAM && home === process.env.HOME);
const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
const project = join(home, "project");
const chatId = projectChatSessionId(project);
const source = { kind: "cake-chat" as const, sessionId: chatId, title: "Project Chat" };
Object.assign(process.env, installFakeClaude(home, {}, helper).env);
const codexProgram = join(home, "codex", "codex");
const codex = installFakeCodex(
  codexProgram,
  { account: codexAccount, version: "0.180.0", mcpServers: ["github"] },
  CAKE_FAKE_CODEX_PROGRAM,
);
process.env.CAKE_CODEX_EXECUTABLE = codexProgram;
const claude = {
  ...pi,
  id: "00000000-0000-4000-8000-0000000000f5",
  name: "Claude",
  integration: "cake.claude",
  provider: "claude",
  modelId: "default",
};
const codexModel = {
  integration: "cake.codex",
  provider: "openai",
  modelId: "image-generation",
};
const piModel = (modelId: string) => ({ provider: "non-chat-fixture", modelId });
const trace = join(home, "images.log");
/** What Pi's provider was asked to draw. */
const drawnByPi = (): { model: string }[] =>
  readFileSync(trace, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const codexTurns = () => codex.requests().filter(({ method }) => method === "turn/start");

let calls = 0;
const server = await startFixtureModelServer({
  assistant: (body) => {
    const last = JSON.parse(body).messages.at(-1);
    const [, invocation] = /CALL (\{.*\}) NOW/.exec(JSON.stringify(last.content)) ?? [];
    return last.role === "tool" || !invocation
      ? fixtureTextReply("Noted")
      : fixtureCakeCall(`call-${++calls}`, JSON.parse(invocation.replaceAll('\\"', '"')));
  },
});
await Promise.all([
  mkdir(project),
  mkdir(paths.state),
  writeFixtureModels(home, { baseUrl: server.baseUrl }),
  mkdir(join(home, "pi", "extensions"), { recursive: true }),
]);
await writeFile(trace, "");
await writeFile(join(home, "pi", "extensions", "provider.ts"), nonChatProviderSource(trace));
const plugin = join(home, "painter.ts");
await writeFile(
  plugin,
  `import type { CakeImageIntegration } from "./integration-sdk";
const painter: CakeImageIntegration = {
  id: "example.painter",
  name: "Painter",
  images: {
    list: async () => [{ provider: "studio", id: "oil", name: "Oil" }],
    generate: async ({ provider, model, prompt }) => ({
      mimeType: "image/png",
      data: "${fixtureImage}",
      revisedPrompt: [provider, model, prompt].join(" / "),
    }),
  },
};
export default painter;
`,
);
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd: project,
  });
git("init", "-q", "-b", "main");
git("commit", "-q", "--allow-empty", "-m", "Start");
const timestamp = new Date(0).toISOString();
await writeFile(
  join(paths.state, "application.json"),
  JSON.stringify({
    version: 7,
    data: {
      ...defaultApplicationState(),
      projects: [
        {
          path: project,
          name: "Project",
          addedAt: timestamp,
          lastOpenedAt: timestamp,
          settings: defaultProjectSettings(),
        },
      ],
      modelPresets: [pi, claude],
      defaultModelPresetId: pi.id,
      // As Cake saved it before other integrations could have image models.
      nonChatModelPreferences: { image: piModel("image-b") },
    },
  }),
);

const invoke = (command: string, input: JsonObject) =>
  agentControl.invoke(command, input, source).pipe(Effect.map((result) => JSON.stringify(result)));
const prefer = (preference: Parameters<typeof updateNonChatModelPreference>[0]["preference"]) =>
  updateNonChatModelPreference({ type: "image", preference });
const switchCodex = Effect.fn("Test.switchCodex")(function* (enabled: boolean) {
  yield* (yield* IntegrationPlugins).setEnabled({ id: "cake.codex", enabled }, () =>
    Effect.succeed(true),
  );
});

/** What the session shows of its answer to this. */
const ask = Effect.fn("Test.ask")(function* (session: CakeSessionHandle, text: string) {
  const known = new Set((yield* session.snapshot()).parts.map(({ id }) => id));
  yield* session.prompt(text);
  const { parts } = yield* observedSnapshot(
    session,
    ({ parts, streaming }) =>
      !streaming && parts.some(({ id, kind }) => !known.has(id) && kind === "tool"),
  ).pipe(Effect.timeout("30 seconds"));
  return parts.filter(({ id, kind }) => !known.has(id) && kind === "tool");
});
let claudeSession: CakeSessionHandle;
/** Has a Claude session make an image, which Claude itself can't. */
const fromClaude = Effect.fn("Test.fromClaude")(function* (input: JsonObject) {
  const call = `Call ${JSON.stringify({ command: "images.generate", input })}`;
  return JSON.stringify(yield* ask(claudeSession, call)).replaceAll("\\", "");
});
/** Has the Project Chat, which Pi runs, call Cake. */
const fromChat = Effect.fn("Test.fromChat")(function* (command: string, input: JsonObject) {
  const chat = yield* acquireAvailable(chatId);
  const shown = yield* ask(chat, `CALL ${JSON.stringify({ command, input })} NOW`);
  return JSON.stringify(shown).replaceAll("\\", "");
}, Effect.scoped);
const madeImage = (shown: string) => {
  const [, path] = /"path":\s*"([^"]+)"/.exec(shown) ?? [];
  assert.ok(path, shown);
  assert.equal(dirname(path), paths.generatedImages);
  assert.ok(shown.includes(`![Generated image](${encodeURI(path)})`), shown);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  return path;
};
const made: string[] = [];

const throughPi = Effect.gen(function* () {
  // The saved choice still means Pi's model.
  made.push(madeImage(yield* fromClaude({ prompt: "A boat" })));
  assert.deepEqual(
    drawnByPi().map(({ model }) => model),
    ["image-b"],
  );
  made.push(madeImage(yield* fromClaude({ prompt: "A boat", model: piModel("image-a") })));
  assert.deepEqual(
    drawnByPi().map(({ model }) => model),
    ["image-b", "image-a"],
  );
  yield* prefer(null);
  const several = yield* fromClaude({ prompt: "A boat" });
  assert.match(several, /Pi has several/);
  assert.match(several, /"modelId":"image-a"/);
  assert.equal(drawnByPi().length, 2);
});
const whileOff = Effect.gen(function* () {
  yield* prefer(codexModel);
  const refused = yield* fromClaude({ prompt: "A boat" });
  assert.match(refused, /Codex is turned off\. Turn it on in Settings → Integrations/);
  assert.match(refused, /did not switch .* Pi, with \{"integration":"pi"/);
  const listed = yield* invoke("settings.providers.list", { type: "image", query: "codex" });
  assert.match(listed, /"total":0\b/);
  assert.equal(drawnByPi().length, 2);
  assert.deepEqual(codex.log(), []);
});
const throughCodex = Effect.gen(function* () {
  yield* switchCodex(true);
  made.push(madeImage(yield* fromClaude({ prompt: "A boat" })));
  assert.equal(codexTurns().length, 1);
  assert.equal(drawnByPi().length, 2);
  assert.deepEqual(codex.left(), []);
  // A permanent chat on Pi uses the same model.
  made.push(madeImage(yield* fromChat("images.generate", { prompt: "A boat" })));
  assert.equal(codexTurns().length, 2);
  // Turned off again, it offers nothing.
  yield* switchCodex(false);
  assert.match(yield* fromClaude({ prompt: "A boat" }), /Codex is turned off/);
  assert.equal(codexTurns().length, 2);
});
const failing = Effect.gen(function* () {
  yield* switchCodex(true);
  const answer = yield* fromClaude({ prompt: "refuse", model: piModel("image-a") });
  assert.match(answer, /Pi made no image: Fixture credit is used up/);
  assert.match(answer, /Codex, with \{"integration":"cake\.codex"/);
  assert.equal(drawnByPi().length, 3);
  assert.equal(codexTurns().length, 2);
  const none = yield* fromClaude({
    prompt: "A boat",
    model: { integration: "cake.claude", provider: "claude", modelId: "default" },
  });
  assert.match(none, /Claude has no image models/);
});
const withoutAgent = Effect.gen(function* () {
  yield* (yield* IntegrationPlugins).install(plugin, () => Effect.succeed(true));
  const registry = yield* IntegrationRegistry;
  assert.ok(!(yield* registry.list()).some(({ id }) => id === "example.painter"));
  // One list, whoever supplies the models.
  for (const [query, integration] of [
    ["image-a", undefined],
    ["codex", "cake.codex"],
    ["painter", "example.painter"],
  ] as const) {
    const listed = yield* invoke("settings.providers.list", { type: "image", query });
    assert.match(listed, /"total":1\b/, listed);
    assert.equal(/"integration":"([^"]+)"/.exec(listed)?.[1], integration);
  }
  const only = { type: "image", integration: "example.painter" };
  assert.match(yield* invoke("settings.providers.list", only), /"total":1\b/);
  yield* prefer({ integration: "example.painter", provider: "studio", modelId: "oil" });
  const shown = yield* fromClaude({ prompt: "A boat" });
  made.push(madeImage(shown));
  assert.ok(shown.includes("studio / oil / A boat"), shown);
});
const afterRestart = Effect.gen(function* () {
  assert.equal(made.length, 5);
  const files = yield* WorkspaceFiles;
  for (const path of made) {
    assert.ok(existsSync(path));
    const image = yield* files.readImage(1, { sessionId: chatId, path });
    assert.equal(image.mimeType, "image/png");
  }
});

const attempt = <A, E, R>(name: string, scenario: Effect.Effect<A, E, R>) =>
  scenario.pipe(
    Effect.scoped,
    Effect.matchCause({
      onFailure: (cause) =>
        console.log(`image-${name}-failed ${JSON.stringify(Cause.pretty(cause))}`),
      onSuccess: () => console.log(`image-${name}-ok`),
    }),
  );
/** One lifetime of Cake. */
const backend = () => makeBackendLive({ paths, homeDirectory: home }, () => Layer.empty);
const ready = Effect.gen(function* () {
  yield* (yield* BackendRecovery).awaitReady();
});
try {
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* ready;
      yield* (yield* IntegrationPlugins).setEnabled({ id: "cake.claude", enabled: true }, () =>
        Effect.succeed(true),
      );
      yield* fromChat("sessions.create", {
        workspacePath: project,
        name: "Claude",
        initialPrompt: "Hello",
        newTodo: true,
        model: claude.name,
        resultDelivery: "ignore",
      });
      const bindings = yield* (yield* SessionBindingStorage).list().pipe(
        // test-time: process — Observe the first binding committed by an external agent.
        Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: (all) => all.length > 0 }),
        Effect.timeout("30 seconds"),
      );
      const binding = bindings[0];
      assert.equal(binding?.integration, "cake.claude");
      // Kept open, as by a window that shows it. Its first turn can already be over, and Cake then
      // closed it.
      claudeSession = yield* openRecipient(binding.sessionId).pipe(
        // test-time: process — The new CLI binding can precede availability of its native session.
        Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 200 }),
      );
      yield* attempt("pi", throughPi);
      yield* attempt("off", whileOff);
      yield* attempt("codex", throughCodex);
      yield* attempt("failing", failing);
      yield* attempt("no-agent", withoutAgent);
    }).pipe(Effect.scoped, Effect.provide(backend())),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* ready;
      yield* attempt("restart", afterRestart);
    }).pipe(Effect.scoped, Effect.provide(backend())),
  );
} finally {
  await server.close();
}
process.exit(0);
