import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Schedule } from "effect";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { acquireAvailable } from "../../../src/domain/cake-chats/cakeChatTargets";
import * as presets from "../../../src/domain/model-presets/modelPresets";
import { start } from "../../../src/domain/project-sessions/projectSessionOperations";
import { IntegrationPlugins } from "../../../src/services/integrations/plugins/IntegrationPlugins";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { fixtureCakeCall, fixtureTextReply } from "../../electron/fixtures/fixture-model";
import { pi, scripted, type Call } from "../../fixtures/integration-acceptance";

/** The scripted integration is the default. Only Pi reaches this server, so every request it
 * sees is either a coordinator turn or a session that wrongly (or explicitly) ran on Pi. */
export function defaultIntegrationSessions(home: string, project: string) {
  const plugin = join(process.cwd(), "tests/fixtures/scripted-integration.ts");
  const approve = () => Effect.succeed(true);
  const results: string[] = [];
  const piWork: string[] = [];
  const assistant = (body: string) => {
    const { messages } = JSON.parse(body);
    const last = messages.at(-1);
    const text = JSON.stringify(last.content);
    if (last.role === "tool") {
      results.push(text);
      return fixtureTextReply(`Handled ${results.length}`);
    }
    const launch = /Launch (\S+) as (\S+)/.exec(text);
    if (launch)
      return fixtureCakeCall(`launch-${launch[1]}`, {
        command: "sessions.create",
        input: {
          workspacePath: project,
          name: launch[1],
          initialPrompt: `WORK ${launch[1]}`,
          newTodo: true,
          resultDelivery: "ignore",
          ...(launch[2] === "default" ? null : { model: scripted.name }),
          // The project is not a Git repository, so reaching the checkout is itself a failure.
          ...(launch[1]?.startsWith("worktree") ? { worktreeName: launch[1] } : null),
        },
      });
    piWork.push(text);
    return fixtureTextReply("Pi did the work");
  };
  const calls = Effect.promise(async () =>
    (await readFile(join(home, "calls.jsonl"), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line): Call => JSON.parse(line)),
  );
  const submissions = calls.pipe(
    Effect.map((log) => log.filter((call) => call.operation === "submit").length),
  );
  const until = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
    read.pipe(
      // test-time: process — Observe the external CLI's transcript and the backend binding journal.
      Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: done }),
      Effect.timeout("12 seconds"),
      Effect.tapError(() => Effect.sync(() => console.error({ results, piWork }))),
    );
  /** Ask a permanent chat to call sessions.create, and return what the tool told it. */
  const launch = Effect.fn("fixture.launch")(function* (
    chat: string,
    name: string,
    model: "default" | "preset",
  ) {
    const before = results.length;
    const parent = yield* acquireAvailable(chat);
    yield* parent.prompt(`Launch ${name} as ${model}`);
    yield* until(
      Effect.sync(() => results.length),
      (count) => count > before,
    );
    yield* until(parent.snapshot(), (snapshot) => !snapshot.streaming);
    return results.at(-1) ?? "";
  });
  const direct = Effect.fn("fixture.direct")(function* (text: string) {
    const sessionId = crypto.randomUUID();
    yield* start({
      sessionId,
      workingDirectory: project,
      text,
      attachments: [],
      renderUserMessageAsMarkdown: false,
      automaticTitle: false,
    });
    return sessionId;
  });
  const owners = Effect.gen(function* () {
    return (yield* (yield* SessionBindingStorage).list()).map((row) => row.integration);
  });

  const beforeRestart = Effect.gen(function* () {
    yield* (yield* BackendRecovery).awaitReady();
    // Permanent chats start on the default model too. The model that this fixture plays is Pi's.
    const { id: _id, name: _name, ...configuration } = pi;
    for (const chat of [CAKE_CHAT_SESSION_ID, projectChatSessionId(project)])
      yield* (yield* acquireAvailable(chat)).applyConfiguration(configuration);
    yield* launch(CAKE_CHAT_SESSION_ID, "global-default", "default");
    yield* launch(projectChatSessionId(project), "project-default", "default");
    // The to-do of the session before is current now, and this one still gets its own.
    const receipt = yield* launch(projectChatSessionId(project), "project-preset", "preset");
    assert.match(receipt, /"title[^,]+project-preset[^,]+,[^,]*isNew[^,]+true/);
    yield* until(submissions, (count) => count === 3);
    // A client that omits the configuration gets the same default as one that sends it.
    const id = yield* direct("WORK omitted");
    yield* until(submissions, (count) => count === 4);
    assert.equal((yield* (yield* SessionBindingStorage).get(id))?.integration, "scripted");
    assert.deepEqual(yield* owners, Array(4).fill("scripted"));
    assert.deepEqual(piWork, []);
  });

  const afterRestart = Effect.gen(function* () {
    yield* (yield* BackendRecovery).awaitReady();
    const plugins = yield* IntegrationPlugins;
    assert.equal((yield* presets.list()).defaultPresetId, scripted.id);
    yield* launch(projectChatSessionId(project), "after-restart", "default");
    yield* until(submissions, (count) => count === 5);

    const refused = Effect.fn("fixture.refused")(function* (name: string, reason: RegExp) {
      const families = yield* SessionFamilyStorage;
      const state = yield* families.state();
      const bindings = yield* owners;
      for (const attempt of [`worktree-${name}`, name]) {
        const result = yield* launch(projectChatSessionId(project), attempt, "default");
        assert.match(result, reason);
        assert.match(result, /default preset/);
        assert.ok(result.includes(scripted.name), result);
        assert.match(result, /did not switch/);
      }
      const failure = yield* direct(`WORK ${name}`).pipe(Effect.flip);
      assert.match(failure.message, reason);
      assert.match(failure.message, /did not switch/);
      // Nothing was reserved for a session that never started.
      assert.deepEqual((yield* families.state()).spawnedSessions, state.spawnedSessions);
      assert.deepEqual(yield* owners, bindings);
      assert.equal(yield* submissions, 5);
      assert.deepEqual(piWork, []);
      assert.equal((yield* presets.list()).defaultPresetId, scripted.id);
    });

    yield* presets.update({ ...scripted, modelId: "withdrawn-model" });
    yield* refused("withdrawn", /Unknown scripted model/);
    yield* presets.update(scripted);
    yield* plugins.remove("scripted", approve);
    yield* refused("removed", /Integration unavailable: scripted/);

    // The same default works again once its integration returns.
    yield* plugins.install(plugin, approve);
    yield* launch(projectChatSessionId(project), "reinstalled", "default");
    yield* until(submissions, (count) => count === 6);
    assert.deepEqual(piWork, []);

    // Only an explicit choice moves new sessions to Pi.
    yield* presets.setDefault(pi.id);
    yield* direct("WORK on Pi");
    yield* until(
      Effect.sync(() => piWork.length),
      (count) => count === 1,
    );
    assert.equal(yield* submissions, 6);
  });
  return { assistant, beforeRestart, afterRestart };
}
