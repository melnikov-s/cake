import { observedSnapshot } from "../../helpers/observed-snapshot";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { acquireAvailable } from "../../../src/domain/cake-chats/cakeChatTargets";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";
import { SubagentCoordinator } from "../../../src/services/subagents/SubagentCoordinator";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { fixtureCakeCall, fixtureTextReply } from "../../electron/fixtures/fixture-model";
import { pi, scripted } from "../../fixtures/integration-acceptance";

// Only Pi uses this local server. Each completion must actually reach the parent's next model input.
export function privateWorkers(scenario: string, home: string, project: string) {
  const missing = scenario === "worker-missing";
  const inherit = scenario === "worker-inherit";
  const setting =
    scenario === "worker-default"
      ? { source: "preset", presetId: scripted.id }
      : scenario === "worker-specific"
        ? {
            source: "model",
            model: {
              provider: pi.provider,
              modelId: pi.modelId,
              integration: scripted.integration,
              thinkingLevel: "off",
              fastMode: false,
            },
          }
        : undefined;
  const marker = inherit
    ? "PRIVATE_PI_RESULT"
    : "SCRIPTED_RESULT: completed the assigned scripted check.";
  const launches: string[] = [];
  const completions: string[] = [];
  const piTasks: string[] = [];
  const task = (label: string) => `Investigate private ${label} evidence SCRIPTED_WORKER`;
  const answer = (label: string) => (missing ? `Rejected ${label}` : `Received ${label}`);
  const assistant = (body: string) => {
    const { messages } = JSON.parse(body);
    const last = messages.at(-1);
    const text = JSON.stringify(last.content);
    if (last.role === "tool") {
      const progress = /^progress-(global|project)$/.exec(last.tool_call_id);
      if (progress) {
        assert.match(text, /noResult.*true/);
        return fixtureTextReply(answer(progress[1]!));
      }
      launches.push(text);
      if (missing && /unavailable/i.test(text) && text.includes(scripted.integration))
        return fixtureTextReply(answer(launches.length === 1 ? "global" : "project"));
      return fixtureTextReply("Delegation processed");
    }
    for (const label of ["global", "project"]) {
      if (text.includes(marker) && text.includes(task(label))) {
        completions.push(text);
        // This is an internal check. Decide it here, so a reminder with the task's title
        // cannot be mistaken for a second Pi assignment.
        return fixtureCakeCall(`progress-${label}`, { command: "messages.no-result", input: {} });
      }
      if (text.includes(task(label))) {
        piTasks.push(text);
        return fixtureTextReply("PRIVATE_PI_RESULT");
      }
      if (text.includes(`Delegate ${label} work`))
        return fixtureCakeCall(`private-${label}`, {
          command: "subagents.start",
          input: { task: task(label), ...(setting || inherit ? null : { model: scripted.name }) },
        });
    }
    return fixtureTextReply("Unexpected private worker turn");
  };
  const run = Effect.gen(function* () {
    yield* (yield* BackendRecovery).awaitReady();
    const bindings = yield* SessionBindingStorage;
    const workers = yield* SubagentCoordinator;
    for (const [label, id] of [
      ["global", CAKE_CHAT_SESSION_ID],
      ["project", projectChatSessionId(project)],
    ] as const) {
      const parent = yield* acquireAvailable(id);
      yield* parent.prompt(`Delegate ${label} work`);
      const settled = yield* observedSnapshot(
        parent,
        (s) =>
          !s.streaming &&
          s.parts.some(
            (p) => p.kind === "text" && p.role === "assistant" && p.text === answer(label),
          ),
      ).pipe(
        Effect.timeout("12 seconds"),
        Effect.tapError(() =>
          Effect.sync(() => console.error({ label, launches, completions, piTasks })),
        ),
      );
      assert.equal(
        settled.parts.filter(
          (p) => p.kind === "text" && p.role === "assistant" && p.text === answer(label),
        ).length,
        1,
      );
      assert.equal(settled.integration ?? "pi", "pi");
      assert.equal(settled.model?.id, pi.modelId);
      assert.equal(yield* bindings.get(id), undefined);
      const records = (yield* workers.storage.list()).filter(
        (record) => record.parentSessionId === id,
      );
      assert.equal(records.length, missing ? 0 : 1);
      if (missing) continue;
      const [worker] = records;
      assert.ok(worker);
      assert.equal(worker.parentProfile, "CakeChatSession");
      assert.equal(worker.status, "complete");
      assert.equal(worker.completionDisposition, "notified");
      assert.equal(worker.task, task(label));
      assert.equal(worker.resolvedModel.integration ?? "pi", inherit ? "pi" : scripted.integration);
      assert.equal(worker.resolvedModel.provider, pi.provider);
      assert.equal(worker.resolvedModel.modelId, pi.modelId);
      const binding = yield* bindings.get(worker.privateSessionId);
      if (inherit) {
        assert.equal(binding, undefined);
        continue;
      }
      assert.equal(binding?.integration, scripted.integration);
      assert.ok(binding);
      const key = createHash("sha256").update(binding.nativeRef).digest("hex");
      const state = JSON.parse(
        yield* Effect.promise(() => readFile(join(home, `${key}.json`), "utf8")),
      );
      assert.equal(state.model.modelId, pi.modelId);
      assert.equal(state.model.provider, pi.provider);
      assert.equal(state.messages.length, 2);
      assert.ok(state.messages[0].text.includes(task(label)));
      assert.equal(state.messages[1].text, marker);
    }
    assert.equal(launches.length, 2);
    assert.equal(completions.length, missing ? 0 : 2);
    for (const input of completions) assert.equal(input.split(marker).length - 1, 1);
    assert.equal(piTasks.length, inherit ? 2 : 0);
  });
  return { run, assistant, missing, inherit, setting };
}
