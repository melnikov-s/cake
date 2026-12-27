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
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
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

// The production backend with its shipped integrations. A Project Chat on Pi gives worktree
// tasks to Claude, which commits, declares readiness and is landed by auto-merge. In all but the
// first, an agent of Claude's own goes on in the worktree after that, and ends in some way.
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
const agents = ["completed", "failed", "stopped", "exited"] as const;
const heard: string[] = [];
const server = await startFixtureModelServer({
  assistant: (body) => {
    const last = JSON.parse(body).messages.at(-1);
    const text = JSON.stringify(last.content);
    heard.push(text);
    const [, task] = /Delegate it: (\w+)/.exec(text) ?? [];
    if (last.role === "tool" || !task) return fixtureTextReply("Noted");
    return fixtureCakeCall(`launch-${task}`, {
      command: "sessions.create",
      input: {
        workspacePath: project,
        name: `Claude task ${task}`,
        initialPrompt:
          task === "alone" ? "FINISH THE TASK" : `FINISH THE TASK, LEAVE THE AGENT ${task}`,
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
      const families = yield* SessionFamilyStorage;
      const bindings = yield* SessionBindingStorage;
      const sessions = yield* CakeSessionRuntimes;
      /** Gives Claude a task, and returns its session once that is open. */
      const delegate = Effect.fn("Test.delegate")(function* (task: string) {
        const known = new Set((yield* bindings.list()).map(({ sessionId }) => sessionId));
        yield* chat.prompt(`Delegate it: ${task}`);
        const all = yield* until(bindings.list(), (rows) => rows.length > known.size);
        const binding = all.find(({ sessionId }) => !known.has(sessionId));
        assert.ok(binding);
        return binding;
      });
      const requestOf = (sessionId: string) =>
        Effect.map(families.state(), ({ autoMergeRequests }) =>
          autoMergeRequests?.findLast((request) => request.sessionId === sessionId),
        );
      type Binding = Effect.Success<ReturnType<typeof delegate>>;
      const landed = Effect.fn("Test.landed")(function* ({ sessionId, workingDirectory }: Binding) {
        const request = yield* until(requestOf(sessionId), (found) =>
          ["landed", "failed"].includes(found?.state ?? ""),
        );
        assert.equal(request?.state, "landed", JSON.stringify(request));
        assert.equal(request?.outcome?.resolutionSucceeded, true, JSON.stringify(request));
        assert.equal(git("rev-parse", "HEAD"), request?.commit);
        assert.equal(existsSync(workingDirectory), false);
      });

      const alone = yield* delegate("alone");
      yield* landed(alone);
      assert.equal(alone.integration, "cake.claude");
      assert.notEqual(alone.workingDirectory, project);
      assert.equal(git("log", "-1", "--format=%s"), "Claude's change");
      assert.equal(existsSync(join(project, "feature.txt")), true);
      // The result comes back to the chat that asked for it.
      yield* until(
        Effect.sync(() => heard.join("\n")),
        (text) => text.includes("The change is committed and checked."),
      );

      for (const ending of agents)
        yield* Effect.gen(function* () {
          const before = git("rev-parse", "HEAD");
          const task = yield* delegate(ending);
          // Usually no window shows a delegated session. An open one must make no difference.
          if (ending === "failed" || ending === "exited") {
            yield* until(sessions.liveSessions(), (live) =>
              live.some(({ sessionId }) => sessionId === task.sessionId),
            );
            yield* sessions.acquireSession(task.sessionId);
          }
          fake.signal(`${ending}-start`, "now");
          // The task is done and its turn is over. Only the agent still uses the worktree.
          const settled = yield* until(
            requestOf(task.sessionId),
            (request) => request !== undefined && request.state !== "pending",
          );
          // Several passes of the worker, which looks once a second.
          yield* Effect.sleep("3 seconds");
          const waiting = yield* requestOf(task.sessionId);
          assert.equal(waiting?.state, "ready", `${ending}: ${JSON.stringify([settled, waiting])}`);
          assert.equal(waiting?.message, "Waiting for session to become idle");
          assert.equal(git("rev-parse", "HEAD"), before);
          assert.equal(existsSync(task.workingDirectory), true);
          if (ending === "exited") fake.kill();
          else fake.signal(ending, ending);
          if (ending === "completed" || ending === "failed") {
            // Claude reads the agent's report, and may still change something because of it.
            yield* Effect.sleep("3 seconds");
            assert.equal((yield* requestOf(task.sessionId))?.state, "ready", ending);
            assert.equal(git("rev-parse", "HEAD"), before);
            fake.signal(`${ending}-answer`, "now");
          }
          yield* landed(task);
          console.log(`claude-agent-${ending}-ok`);
        }).pipe(Effect.scoped);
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
