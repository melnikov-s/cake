import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Schedule } from "effect";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type ProjectSettings,
} from "../../../src/contracts/application/application-data";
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

/**
 * The production backend with its shipped integrations and real stores. A Project Chat on Pi gives
 * worktree tasks to a fake Claude. `instructions` says what each named task asks of it.
 */
export async function startDelegation(
  instructions: (task: string) => string,
  settings: Partial<ProjectSettings> = {},
  correction?: string,
) {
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
  /** Everything that the Project Chat's model was given, oldest first. */
  const heard: string[] = [];
  const server = await startFixtureModelServer({
    assistant: (body) => {
      const last = JSON.parse(body).messages.at(-1);
      const text = JSON.stringify(last.content);
      // A failed check now goes to the batch agent. It must explicitly return the
      // failed commit before Claude can start the correction turn.
      if (correction && last.role !== "tool" && text.includes("The merge check failed on")) {
        const failed = /: session ([^,]+), commit ([a-f0-9]+), worktree /.exec(text);
        if (failed)
          return fixtureCakeCall("send-back", {
            command: "worktrees.requestCorrection",
            input: { sessionId: failed[1], commit: failed[2], instructions: correction },
          });
      }
      heard.push(text);
      const [, task] = /Delegate it: (\w+)/.exec(text) ?? [];
      if (last.role === "tool" || !task) return fixtureTextReply("Noted");
      return fixtureCakeCall(`launch-${task}`, {
        command: "sessions.create",
        input: {
          workspacePath: project,
          name: `Claude task ${task}`,
          initialPrompt: instructions(task),
          worktreeName: `claude-task-${task}`,
          newTodo: true,
          model: claude.name,
          resultDelivery: "reply",
        },
      });
    },
  });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: project, encoding: "utf8" }).trim();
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
            settings: { ...defaultProjectSettings(), ...settings },
          },
        ],
        modelPresets: [pi, claude],
        defaultModelPresetId: pi.id,
      },
    }),
  );
  const until = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
    read.pipe(
      // test-time: process — Wait for real Git, the fake CLI log or committed backend state; no shared notification.
      Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: done }),
      Effect.timeout("40 seconds"),
      Effect.tapError(() =>
        Effect.sync(() => console.error(heard.slice(-3), fake.log().slice(-6))),
      ),
    );
  /** One lifetime of Cake. */
  const backend = Layer.unwrap(
    Effect.sync(() => makeBackendLive({ paths, homeDirectory: home }, () => Layer.empty)),
  );
  const ready = Effect.gen(function* () {
    yield* (yield* BackendRecovery).awaitReady();
    yield* (yield* IntegrationPlugins).setEnabled({ id: "cake.claude", enabled: true }, () =>
      Effect.succeed(true),
    );
  });
  /** Has the Project Chat give Claude a task, and returns its session once that is open. */
  const delegate = Effect.fn("Test.delegate")(function* (task: string) {
    const bindings = yield* SessionBindingStorage;
    const chat = yield* acquireAvailable(projectChatSessionId(project));
    const known = new Set((yield* bindings.list()).map(({ sessionId }) => sessionId));
    yield* chat.prompt(`Delegate it: ${task}`);
    const all = yield* until(bindings.list(), (rows) => rows.length > known.size);
    const binding = all.find(({ sessionId }) => !known.has(sessionId));
    assert.ok(binding);
    return binding;
  });
  const requestOf = Effect.fn("Test.requestOf")(function* (sessionId: string) {
    const { autoMergeRequests } = yield* (yield* SessionFamilyStorage).state();
    return autoMergeRequests?.findLast((request) => request.sessionId === sessionId);
  });
  return {
    project,
    fake,
    heard,
    git,
    until,
    backend,
    ready,
    delegate,
    requestOf,
    close: server.close,
  };
}
