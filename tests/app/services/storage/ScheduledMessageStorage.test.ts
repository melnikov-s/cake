import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, expect } from "vitest";
import type { ScheduledMessage } from "../../../../src/contracts/scheduled-messages/scheduled-message-data";
import {
  makePlanLimitStorageLive,
  PlanLimitStorage,
} from "../../../../src/services/storage/PlanLimitStorage";
import {
  makeScheduledMessageStorageLive,
  ScheduledMessageStorage,
} from "../../../../src/services/storage/ScheduledMessageStorage";

let directory = "";
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "cake-triggers-"));
});
afterEach(() => rm(directory, { recursive: true, force: true }));
const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);

const timed = {
  id: "8de1a807-dc99-49ee-8d35-7a3ed20bef06",
  targetSessionId: "session-1",
  text: "Check the build",
  sendAt: "2030-01-01T12:00:00.000Z",
  createdAt: "2030-01-01T11:00:00.000Z",
  repeatEverySeconds: 180,
  pendingOccurrenceId: "one",
};

it.effect("loads messages saved before triggers existed, and keeps triggers", () =>
  Effect.gen(function* () {
    const file = join(directory, "scheduled-messages.json");
    yield* Effect.promise(() => writeFile(file, JSON.stringify({ version: 1, data: [timed] })));
    const storage = yield* ScheduledMessageStorage;
    expect(yield* storage.load()).toEqual([timed]);
    const waiting: ScheduledMessage = {
      id: "b4e2a064-09ab-428b-a479-33546d017746",
      targetSessionId: "session-1",
      createdAt: timed.createdAt,
      model: {
        provider: "openai-codex",
        modelId: "gpt-5.6",
        thinkingLevel: "low",
        fastMode: false,
      },
      trigger: {
        condition: { _tag: "PlanLimitHit", plan: { id: "cake.claude", name: "Claude" } },
        state: { lastEventId: "one" },
      },
    };
    yield* storage.save([timed, waiting]);
    expect(yield* storage.load()).toEqual([timed, waiting]);
  }).pipe(
    Effect.provide(
      Layer.suspend(() => makeScheduledMessageStorageLive(directory)).pipe(Layer.provide(platform)),
    ),
  ),
);

it.effect("keeps plan limits across a restart", () =>
  Effect.gen(function* () {
    const storage = yield* PlanLimitStorage;
    expect(yield* storage.load()).toEqual([]);
    const outage = {
      planId: "cake.claude",
      id: "outage",
      hitAt: timed.createdAt,
      refusedAt: timed.createdAt,
      limits: [
        {
          id: "five_hour",
          resetsAt: timed.sendAt,
          refusedAt: timed.createdAt,
          refusals: 0,
        },
      ],
    };
    yield* storage.save([outage]);
    expect(yield* storage.load()).toEqual([outage]);
    const text = yield* Effect.promise(() => readFile(join(directory, "plan-limits.json"), "utf8"));
    expect(JSON.parse(text)).toMatchObject({ version: 1 });
  }).pipe(
    Effect.provide(
      Layer.suspend(() => makePlanLimitStorageLive(directory)).pipe(Layer.provide(platform)),
    ),
  ),
);
