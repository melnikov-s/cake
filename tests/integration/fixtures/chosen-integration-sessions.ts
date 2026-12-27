import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Schedule, Schema } from "effect";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  serializeModelReference,
  splitModelReferences,
} from "../../../src/contracts/model-presets/model-reference";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { acquireAvailable } from "../../../src/domain/cake-chats/cakeChatTargets";
import { IntegrationPlugins } from "../../../src/services/integrations/plugins/IntegrationPlugins";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { fixtureCakeCall, fixtureTextReply } from "../../electron/fixtures/fixture-model";
import { fleet } from "../../fixtures/integration-acceptance";

interface HarborCall {
  readonly operation: "create" | "submit";
  readonly nativeRef: string;
  readonly model?: object;
}

/** Both permanent chats choose integrations by reference, by name and by preset. The chats run on
 * Pi, whose model has the same provider and ID, so a lost integration shows up as Pi work. */
export function chosenIntegrationSessions(home: string, project: string) {
  const results: string[] = [];
  const piWork: string[] = [];
  /** Plays the chat's model: it makes the Cake call that the message spells out. */
  const assistant = (body: string) => {
    const { messages } = JSON.parse(body);
    const last = messages.at(-1);
    const text: string =
      typeof last.content === "string"
        ? last.content
        : last.content.map((part: { text?: string }) => part.text ?? "").join("\n");
    if (last.role === "tool") {
      results.push(text);
      return fixtureTextReply(`Handled ${results.length}`);
    }
    const call = /^Call (.*)$/m.exec(text)?.[1];
    if (call) return fixtureCakeCall(`call-${results.length}`, JSON.parse(call));
    piWork.push(text);
    return fixtureTextReply("Pi did the work");
  };
  const calls = Effect.promise(async () =>
    (await readFile(join(home, "calls.jsonl"), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line): HarborCall => JSON.parse(line)),
  );
  const until = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
    read.pipe(
      Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: done }),
      Effect.timeout("12 seconds"),
      Effect.tapError(() => Effect.sync(() => console.error({ results, piWork }))),
    );

  /** One permanent chat, as its agent sees it. */
  const agent = (label: string, chat: string) => {
    /** Makes a Cake call from the chat, and returns the text its agent reads. */
    const call = Effect.fn("fixture.call")(function* (command: string, input: object) {
      const before = results.length;
      const parent = yield* acquireAvailable(chat);
      yield* parent.prompt(`Call ${JSON.stringify({ command, input })}`);
      yield* until(
        Effect.sync(() => results.length),
        (count) => count > before,
      );
      yield* until(parent.snapshot(), (snapshot) => !snapshot.streaming);
      return results.at(-1) ?? "";
    });
    const create = (name: string, model: object) =>
      call("sessions.create", {
        workspacePath: project,
        name,
        initialPrompt: `WORK ${name}`,
        model,
        resultDelivery: "ignore",
        newTodo: true,
        // The project is not a Git repository, so reaching the checkout is itself a failure.
        ...(name.startsWith("worktree") ? { worktreeName: name } : null),
      });
    /** Drafts are not among a chat's own commands, but its MCP clients have them. */
    const draft = Effect.fn("fixture.draft")(function* (name: string, model: object) {
      const parent = yield* acquireAvailable(chat);
      return yield* parent
        .callCakeTool("sessions.create-draft", {
          workspacePath: project,
          name,
          initialPrompt: `WORK ${name}`,
          model: Schema.decodeUnknownSync(Schema.Json)(model),
        })
        .pipe(Effect.match({ onSuccess: ({ text }) => text, onFailure: (error) => error.message }));
    });
    /** Launches a session, and returns what the integration was asked to run. */
    const launched = Effect.fn("fixture.launched")(function* (name: string, model: object) {
      const before = (yield* calls).length;
      const receipt = yield* create(name, model);
      const sessionId = /"sessionId": "([^"]+)"/.exec(receipt)?.[1];
      assert.ok(sessionId, receipt);
      const log = yield* until(calls, (all) => all.length === before + 2);
      const [created, submitted] = log.slice(before);
      assert.equal(created?.operation, "create");
      assert.equal(submitted?.operation, "submit");
      assert.equal(submitted?.nativeRef, created?.nativeRef);
      const rows = yield* (yield* SessionBindingStorage).list();
      const row = rows.find((entry) => entry.nativeRef === created?.nativeRef);
      assert.equal(row?.integration, "harbor");
      return created?.model;
    });
    return { label, call, create, draft, launched };
  };
  const agents = [
    agent("global", CAKE_CHAT_SESSION_ID),
    agent("project", projectChatSessionId(project)),
  ];

  /** What an agent finds between the tags of a reference, passed on as it is. */
  const inside = (text: string): Record<string, unknown> => {
    const token = splitModelReferences(text).find((part) => part.model)?.text;
    assert.ok(token, text);
    return JSON.parse(token.slice("<cake-model>".length, -"</cake-model>".length));
  };
  /** What the composer inserts for a model picked with #. */
  const picked = (options?: Record<string, string>) =>
    inside(
      serializeModelReference({
        integration: "harbor",
        integrationName: "Harbor",
        provider: "fixture",
        modelId: "harbor-deep",
        ...(options ? { options } : null),
        thinkingLevel: "off",
        fastMode: false,
      }),
    );
  const deep = (options: object) => ({ provider: "fixture", modelId: "harbor-deep", options });

  const run = Effect.gen(function* () {
    yield* (yield* BackendRecovery).awaitReady();
    const bindings = yield* SessionBindingStorage;
    const families = yield* SessionFamilyStorage;
    for (const { label, call, create, launched } of agents) {
      // A reference that the user inserted. The integration fills in what nobody chose.
      assert.deepEqual(
        yield* launched(`${label}-reference`, picked({ effort: "high", region: "south" })),
        deep({ region: "south", gatewayPhrase: "harbor-secret-default", effort: "high" }),
      );

      // Only its name: "use Harbor". Everything needed to launch comes from models.list.
      const all = yield* call("models.list", {});
      assert.match(all, /^harbor\tHarbor$/m);
      const listed = yield* call("models.list", { integration: "Harbor" });
      assert.match(listed, /^Harbor: 2 models$/m);
      assert.match(listed, /^Options for every model: region=north\|south \(default north\)$/m);
      const row = /^1\t(\S+)\t(\S+)\tHarbor Deep\teffort=low\|high \(default low\)$/m.exec(listed);
      assert.ok(row, listed);
      const target = /"integration":"[^"]+"/.exec(listed)?.[0];
      assert.deepEqual(
        yield* launched(`${label}-named`, {
          ...JSON.parse(`{${target}}`),
          provider: row[1],
          modelId: row[2],
          thinkingLevel: "off",
          options: { effort: "high" },
        }),
        deep({ region: "north", gatewayPhrase: "harbor-secret-default", effort: "high" }),
      );
      assert.deepEqual(
        yield* launched(`${label}-default`, { integration: "harbor", thinkingLevel: "off" }),
        {
          provider: "fixture",
          modelId: "fixture-model",
          options: { region: "north", gatewayPhrase: "harbor-secret-default" },
        },
      );

      // A reference to a preset leaves its credential behind, and the launch puts it back.
      const { text } = JSON.parse(yield* call("models.reference", { model: fleet.name }));
      const reference = inside(text);
      assert.deepEqual(reference.withheldOptions, ["gatewayPhrase"]);
      assert.equal(reference.integrationName, "Harbor");
      assert.deepEqual(
        yield* launched(`${label}-preset`, reference),
        deep({ region: "north", gatewayPhrase: "harbor-secret-preset", effort: "high" }),
      );
      const info = yield* call("models.info", { name: fleet.name });
      assert.match(info, /"withheldOptions": \[\s*"gatewayPhrase"/);
      assert.match(
        yield* create(`${label}-stale`, { ...reference, preset: { id: crypto.randomUUID() } }),
        /relies on gatewayPhrase from a preset/,
      );
    }
    assert.doesNotMatch(results.join("\n"), /harbor-secret|captain@|HARBOR_ACCOUNT/);

    // Whatever cannot run as asked is refused, and nothing is left behind.
    const refused = Effect.fn("fixture.refused")(function* (
      name: string,
      model: object,
      reason: RegExp,
    ) {
      const before = {
        spawned: (yield* families.state()).spawnedSessions,
        rows: yield* bindings.list(),
        log: yield* calls,
      };
      for (const { label, call, create, draft } of agents) {
        for (const result of [
          yield* create(`worktree-${label}-${name}`, model),
          yield* create(`${label}-${name}`, model),
          yield* draft(`${label}-${name}`, model),
          yield* call("models.reference", { model }),
        ]) {
          assert.match(result, reason);
          assert.match(result, /did not switch/);
        }
      }
      assert.deepEqual(
        {
          spawned: (yield* families.state()).spawnedSessions,
          rows: yield* bindings.list(),
          log: yield* calls,
        },
        before,
      );
    });
    yield* refused("option", picked({ effort: "extreme" }), /Unsupported model option: effort/);
    yield* Effect.promise(() => writeFile(join(home, "withdrawn"), ""));
    yield* refused("withdrawn", picked(), /Harbor can’t use fixture\/harbor-deep: Unknown model/);
    yield* (yield* IntegrationPlugins).remove("harbor", () => Effect.succeed(true));
    yield* refused("removed", picked(), /Integration unavailable: harbor/);
    for (const { call } of agents) {
      assert.doesNotMatch(yield* call("models.list", {}), /Integrations;/);
      assert.match(
        yield* call("models.list", { integration: "harbor" }),
        /Integration unavailable: harbor.*Turned on now: none/,
      );
    }
    assert.deepEqual(piWork, []);
  });
  return { assistant, run };
}
