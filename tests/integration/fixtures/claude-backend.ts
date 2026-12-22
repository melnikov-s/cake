import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Schedule } from "effect";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { acquireAvailable } from "../../../src/domain/cake-chats/cakeChatTargets";
import { IntegrationPlugins } from "../../../src/services/integrations/plugins/IntegrationPlugins";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import {
  fixtureCakeCall,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "../../electron/fixtures/fixture-model";
import { pi } from "../../fixtures/integration-acceptance";
import { installFakeClaude } from "../../helpers/fakeClaude";

// The production backend with its shipped integrations. A Project Chat on Pi gives a worktree
// task to Claude, which commits, declares readiness and is landed by auto-merge.
const home = process.env.CAKE_HOME;
const helper = process.env.CAKE_FAKE_CLAUDE_PROGRAM;
assert.ok(home && helper && home === process.env.HOME);
const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
const project = join(home, "project");
const fake = installFakeClaude(home, {}, helper);
Object.assign(process.env, fake.env);
const claude = {
  ...pi,
  id: "00000000-0000-4000-8000-0000000000f5",
  name: "Claude",
  integration: "cake.claude",
  provider: "claude",
  modelId: "default",
};
const heard: string[] = [];
const server = await startFixtureModelServer({
  assistant: (body) => {
    const last = JSON.parse(body).messages.at(-1);
    const text = JSON.stringify(last.content);
    heard.push(text);
    if (last.role === "tool" || !text.includes("Delegate it")) return fixtureTextReply("Noted");
    return fixtureCakeCall("launch-claude", {
      command: "sessions.create",
      input: {
        workspacePath: project,
        name: "Claude task",
        initialPrompt: "FINISH THE TASK",
        worktreeName: "claude-task",
        model: claude.name,
        resultDelivery: "reply",
      },
    });
  },
});
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: project, encoding: "utf8" }).trim();
const until = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
  read.pipe(
    Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: done }),
    Effect.timeout("40 seconds"),
    Effect.tapError(() => Effect.sync(() => console.error(heard.slice(-3), fake.log().slice(-6)))),
  );
try {
  await Promise.all([
    mkdir(project),
    mkdir(paths.state),
    writeFixtureModels(home, { baseUrl: server.baseUrl }),
  ]);
  git("init", "-b", "main");
  git("config", "user.email", "cake@example.test");
  git("config", "user.name", "Cake Test");
  git("commit", "--allow-empty", "-m", "base");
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
            autoMergeEnabled: true,
          },
        ],
        modelPresets: [pi, claude],
        defaultModelPresetId: pi.id,
      },
    }),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* (yield* BackendRecovery).awaitReady();
      yield* (yield* IntegrationPlugins).setEnabled({ id: "cake.claude", enabled: true }, () =>
        Effect.succeed(true),
      );
      const chat = yield* acquireAvailable(projectChatSessionId(project));
      yield* chat.prompt("Delegate it");
      const families = yield* SessionFamilyStorage;
      const state = yield* until(families.state(), ({ autoMergeRequests }) =>
        ["landed", "failed"].includes(autoMergeRequests?.at(-1)?.state ?? ""),
      );
      const request = state.autoMergeRequests?.at(-1);
      assert.equal(request?.state, "landed", JSON.stringify(request));
      assert.equal(request?.outcome?.resolutionSucceeded, true, JSON.stringify(request));
      const [binding] = yield* (yield* SessionBindingStorage).list();
      assert.equal(binding?.integration, "cake.claude");
      assert.notEqual(binding?.workingDirectory, project);
      assert.equal(existsSync(binding?.workingDirectory ?? ""), false);
      assert.equal(git("log", "-1", "--format=%s"), "Claude's change");
      assert.equal(existsSync(join(project, "feature.txt")), true);
      // The result comes back to the chat that asked for it.
      yield* until(
        Effect.sync(() => heard.join("\n")),
        (text) => text.includes("The change is committed and checked."),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(makeBackendLive({ paths, homeDirectory: home }, () => Layer.empty)),
    ),
  );
  console.log("claude-backend-ok");
} finally {
  await server.close();
}
process.exit(0);
