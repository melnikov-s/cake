import { DatabaseSync } from "node:sqlite";
import { describe, expect } from "vitest";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Queue, Schema, Stream } from "effect";
import { parseCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHmac, randomUUID } from "node:crypto";
import { automationDefinition, automationFixture } from "../helpers/automationFixture";
import { automationHandlers } from "../../../src/ipc/server/AutomationHandlers";
import * as definitions from "../../../src/domain/automations/automationDefinitions";
import * as runs from "../../../src/domain/automations/automationRuns";
import * as controls from "../../../src/domain/automations/automationControl";
import { acceptWebhook, rotateWebhookSecret } from "../../../src/domain/automations/githubWebhooks";
import { createAutomationOperations } from "../../../src/domain/automations/cake-automation-operations";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { projectCakeOperations } from "../../../src/layers/AgentOperations";
import { makePiCallbackExecutor } from "../../../src/services/pi/PiCallbackAdapter";
import { TaskInputStorage } from "../../../src/services/storage/TaskInputStorage";
import { toJsonValue } from "../../../src/utils/to-json-value";
import { AttachmentUploads } from "../../../src/services/filesystem/AttachmentUploads";
import { RendererConnection } from "../../../src/ipc/protocol/RendererConnectionMiddleware";
import { AutomationTriggerResult } from "../../../src/contracts/automations/automation-control";
import type { JsonObject } from "../../../src/contracts/serialization/json-contract";
import { unusedTemplate } from "../helpers/unusedTemplate";

const execution = {
  signal: new AbortController().signal,
  toolCallId: "automation-tool-test",
  runtime: {},
};
const TriggerReceipt = Schema.Struct({
  ok: Schema.Literal(true),
  command: Schema.String,
  result: AutomationTriggerResult,
});
const registryFor = (
  f: Effect.Success<ReturnType<typeof automationFixture>>,
  caller = "ordinary-session",
) => {
  const run = makePiCallbackExecutor(f.context);
  return new CakeOperationRegistry(
    createAutomationOperations(
      (command, input, signal) => run(controls.invoke(command, input, caller), { signal }),
      false,
      false,
    ),
  );
};
const invoke = (registry: CakeOperationRegistry, command: string, input: JsonObject) =>
  Effect.tryPromise(() => registry.invoke({ command, input }, execution)).pipe(
    Effect.map((receipt) => ({
      ...receipt,
      details: Schema.decodeUnknownSync(
        Schema.Struct({ protocol: Schema.Literal("cake.operation/v1"), result: Schema.Json }),
      )(receipt.details).result,
    })),
  );
const finish = (f: Effect.Success<ReturnType<typeof automationFixture>>, sessionId: string) =>
  f.complete(sessionId).pipe(
    Effect.andThen(
      f.records.changes().pipe(
        Stream.filter((ledger) =>
          ledger.runs.some((run) => run.sessionId === sessionId && run.status._tag !== "running"),
        ),
        Stream.take(1),
        Stream.runDrain,
      ),
    ),
  );

describe("automation Cake tools parity", () => {
  it.effect(
    "opens legacy original notes and carries intentional notes across runs without pooling automations",
    () =>
      Effect.gen(function* () {
        const f = yield* automationFixture();
        yield* Effect.gen(function* () {
          const created = yield* definitions.create({
            definition: automationDefinition(),
            initialState: "paused",
          });
          const other = yield* definitions.create({
            definition: automationDefinition({ name: "Other notes" }),
            initialState: "paused",
          });
          const legacyOwner = randomUUID();
          const sourceId = randomUUID();
          const sourceSessionId = randomUUID();
          const legacyText = "Original legacy finding. " + "long exact note — ".repeat(330);
          yield* f.records.transact((ledger) =>
            Effect.succeed({
              ledger: {
                ...ledger,
                automations: ledger.automations.map((item) =>
                  item.id === created.id ? { ...item, memoryId: legacyOwner } : item,
                ),
              },
              result: undefined,
            }),
          );
          {
            using db = new DatabaseSync(join(f.notesDirectory, "automation-memory.sqlite"));
            db.exec(`PRAGMA user_version = 1;
            CREATE TABLE memory_notes(id INTEGER PRIMARY KEY, memory_id TEXT NOT NULL, data TEXT NOT NULL);
            CREATE TABLE memory_nodes(id INTEGER PRIMARY KEY, memory_id TEXT NOT NULL, data TEXT NOT NULL);`);
            db.prepare("INSERT INTO memory_notes(memory_id, data) VALUES (?, ?)").run(
              legacyOwner,
              JSON.stringify({ sourceId, sourceSessionId, text: legacyText }),
            );
            db.prepare("INSERT INTO memory_nodes(memory_id, data) VALUES (?, ?)").run(
              legacyOwner,
              "retired and deliberately unreadable",
            );
          }
          const page = yield* automationHandlers["automations.notes"]({ automationId: created.id });
          expect(page.notes).toEqual([
            expect.objectContaining({ sourceId, sourceSessionId, nextOffset: 320 }),
          ]);
          const old = yield* automationHandlers["automations.readNote"]({
            automationId: created.id,
            sourceId,
          });
          const rest = yield* automationHandlers["automations.readNote"]({
            automationId: created.id,
            sourceId,
            offset: old.nextOffset ?? 0,
          });
          expect(old.text + rest.text).toBe(legacyText);
          yield* runs.trigger(created.id);
          const first = yield* Queue.take(f.started);
          expect(first.options.additionalSystemPrompt).toContain("Original legacy finding");
          expect(first.options.allowedCakeOperations).toContain("notes.write");
          const saved = yield* Effect.promise(() =>
            first.options.automationControl!(
              "notes.write",
              { text: "Bounded decision for the next run" },
              execution.signal,
            ),
          );
          const { sourceId: savedId } = yield* Schema.decodeUnknownEffect(
            Schema.Struct({ sourceId: Schema.String }),
          )(saved);
          yield* finish(f, first.sessionId);
          yield* runs.trigger(created.id);
          const second = yield* Queue.take(f.started);
          expect(second.options.additionalSystemPrompt).toContain(
            "Bounded decision for the next run",
          );
          const listed = yield* Effect.promise(() =>
            second.options.automationControl!("notes.list", { limit: 1 }, execution.signal),
          );
          expect(listed).toMatchObject({
            notes: [{ sourceId: savedId, sourceSessionId: first.sessionId }],
            nextBefore: expect.any(Number),
          });
          const exact = yield* Effect.promise(() =>
            second.options.automationControl!(
              "notes.read",
              { sourceId: savedId },
              execution.signal,
            ),
          );
          expect(exact).toMatchObject({
            text: "Bounded decision for the next run",
            sourceSessionId: first.sessionId,
          });
          const foreign = yield* Effect.flip(
            automationHandlers["automations.readNote"]({
              automationId: other.id,
              sourceId: savedId,
            }),
          );
          expect(foreign.code).toBe("not-found");
          const forged = yield* Effect.flip(
            controls.invoke("notes.write", { text: "forged", sourceSessionId }, second.sessionId),
          );
          expect(forged).toBeDefined();
          yield* finish(f, second.sessionId);
          yield* runs.trigger(other.id);
          const isolated = yield* Queue.take(f.started);
          expect(isolated.options.additionalSystemPrompt).not.toContain(
            "Bounded decision for the next run",
          );
          yield* finish(f, isolated.sessionId);
          using db = new DatabaseSync(join(f.notesDirectory, "automation-memory.sqlite"), {
            readOnly: true,
          });
          expect(db.prepare("SELECT data FROM memory_nodes").get()?.data).toBe(
            "retired and deliberately unreadable",
          );
        }).pipe(Effect.provide(f.context));
      }),
  );

  it.effect(
    "projects webhook delivery metadata without exposing external review input to agent tools",
    () =>
      Effect.gen(function* () {
        const f = yield* automationFixture();
        const registry = registryFor(f);
        yield* Effect.gen(function* () {
          const a = yield* definitions.create({
            initialState: "paused",
            definition: {
              ...automationDefinition(),
              context: { _tag: "Project", projectPath: "/projects/cake" },
              trigger: {
                _tag: "Webhook",
                filter: {
                  event: "pull_request_review",
                  repository: "example/repo",
                  action: "submitted",
                  fields: ["body", "title", "reviewer", "state"],
                },
              },
            },
          });
          const id = randomUUID();
          const { secret } = yield* rotateWebhookSecret(a.id);
          yield* definitions.changeState(a.id, { _tag: "active" }, true);
          const raw = Buffer.from(
            JSON.stringify({
              action: "submitted",
              repository: { full_name: "example/repo" },
              pull_request: { number: 42, title: "UNTRUSTED_TITLE" },
              review: {
                body: "UNTRUSTED_PROSE",
                user: { login: "UNTRUSTED_REVIEWER" },
                state: "UNTRUSTED_STATE",
              },
            }),
          );
          expect(
            yield* acceptWebhook(a.id, {
              id,
              event: "pull_request_review",
              raw,
              signature: `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`,
            }),
          ).toBe("queued");
          const visible = yield* invoke(registry, "automations.history", { automationId: a.id });
          expect(visible.details).toMatchObject({
            occurrences: [
              {
                source: {
                  _tag: "Webhook",
                  deliveryId: id,
                  event: "pull_request_review",
                  action: "submitted",
                  repository: "example/repo",
                  pullRequest: 42,
                },
                disposition: { _tag: "queued" },
              },
            ],
          });
          expect(JSON.stringify(visible)).not.toMatch(/UNTRUSTED_|bodyDigest/);
          expect(JSON.stringify(visible)).not.toContain(secret);
          yield* runs.drain(a.id, true);
          const { sessionId } = yield* Queue.take(f.started);
          const startedRun = yield* runs.runForSession(sessionId);
          yield* runs.settle(startedRun.id, "failed", "Provider echoed UNTRUSTED_FAILURE_PROSE");
          const agentHistory = yield* invoke(registry, "automations.history", {
            automationId: a.id,
          });
          expect(agentHistory.details).toMatchObject({
            runs: [
              {
                id: startedRun.id,
                status: { _tag: "failed", finishedAt: expect.any(String) },
              },
            ],
          });
          expect(JSON.stringify(agentHistory)).not.toMatch(/UNTRUSTED_|bodyDigest/);
          expect(
            (yield* definitions.history({ automationId: a.id })).runs[0]?.status,
          ).toMatchObject({
            _tag: "failed",
            reason: "Provider echoed UNTRUSTED_FAILURE_PROSE",
          });
          yield* f.complete(sessionId);
        }).pipe(Effect.provide(f.context));
      }),
  );
  it.effect("forwards only caller-owned task input references into a saved automation", () =>
    Effect.gen(function* () {
      const f = yield* automationFixture();
      yield* Effect.gen(function* () {
        const inputs = yield* TaskInputStorage;
        const owner = crypto.randomUUID();
        const references = yield* inputs.isolate(owner, [
          { kind: "text", name: "private.txt", text: "EXPLICITLY FORWARDED ORIGINAL" },
        ]);
        const base = automationDefinition();
        const command = toJsonValue({
          definition: { ...base, task: { ...base.task, attachments: references } },
          initialState: "active",
        });
        expect(
          (yield* controls
            .invoke("automations.create", command, crypto.randomUUID())
            .pipe(Effect.result))._tag,
        ).toBe("Failure");
        expect(f.records.snapshot().automations).toHaveLength(0);
        const result = yield* controls.invoke("automations.create", command, owner);
        expect(JSON.stringify(result)).not.toContain("EXPLICITLY FORWARDED ORIGINAL");
        const saved = f.records.snapshot().automations[0];
        if (!saved) throw new Error("Expected the saved automation");
        expect(saved.definition.task.attachments).toEqual(references);
        yield* runs.trigger(saved.id);
        const started = yield* Queue.take(f.started);
        expect((yield* inputs.list(started.sessionId, {})).references).toEqual(references);
        yield* finish(f, started.sessionId);
      }).pipe(Effect.provide(f.context));
    }),
  );
  it.effect(
    "lets a global automation launch an independent Project Session with explicit automation provenance",
    () =>
      Effect.gen(function* () {
        const f = yield* automationFixture();
        yield* Effect.gen(function* () {
          const a = yield* definitions.create({
            definition: automationDefinition(),
            initialState: "active",
          });
          yield* runs.trigger(a.id);
          const automated = yield* Queue.take(f.started);
          const gateway = f.captured[0]?.automationControl;
          expect(gateway).toBeDefined();
          if (!gateway) return;
          const operations = projectCakeOperations(automated.options)({
            host: { appendEntry: () => undefined },
            api: () => {
              throw new Error("Registration must not read the lazy runtime API");
            },
            sessionId: () => automated.sessionId,
            publishSnapshot: async () => undefined,
            getAvailableOfType: async () => [],
            resolveWidgetTemplate: unusedTemplate,
          });
          const names = operations.map((item) => item.command);
          expect(names).toEqual(
            expect.arrayContaining([
              "projects.list",
              "projects.info",
              "session.info",
              "session.set-model",
              "models.list",
              "sessions.create",
            ]),
          );
          expect(names).not.toContain("artifacts.create");
          expect(names).not.toContain("settings.update");
          const registry = new CakeOperationRegistry(operations);
          expect((yield* invoke(registry, "projects.list", {})).details).toMatchObject({
            projects: [{ path: "/projects/cake" }],
          });
          expect(
            (yield* invoke(registry, "projects.info", { path: "/projects/cake" })).details,
          ).toMatchObject({ project: { path: "/projects/cake" } });
          const result = yield* invoke(registry, "sessions.create", {
            workspacePath: "/projects/cake",
            name: "Review",
            initialPrompt: "Review the proposed change.",
          });
          const receipt = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              ok: Schema.Literal(true),
              sessionId: Schema.String,
              status: Schema.Literal("started"),
            }),
          )(result.details);
          const project = yield* Queue.take(f.started);
          expect(project.sessionId).toBe(receipt.sessionId);
          expect(project.options.cwd).toBe("/projects/cake");
          expect(parseCrossSessionMessage(project.text)?.metadata.sender).toMatchObject({
            kind: "automation-session",
            sessionId: automated.sessionId,
            title: a.definition.name,
          });
          expect(parseCrossSessionMessage(project.text)?.metadata.expectsResponse).toBe(false);
          expect(
            yield* (yield* SessionFamilyStorage).familyForMember(project.sessionId),
          ).toBeUndefined();
          expect(f.records.snapshot().runs).toHaveLength(1);
          const handle = yield* f.sessions.acquireSession(project.sessionId);
          expect(handle.profile).toBe("ProjectSession");
          const ready = yield* Deferred.make<void>();
          const settled = yield* handle.updates.pipe(
            Stream.tap(() => Deferred.succeed(ready, undefined)),
            Stream.filter(
              (update) => update._tag === "Event" && update.event.type === "turn-settled",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* Deferred.await(ready);
          yield* f.complete(project.sessionId);
          yield* Fiber.join(settled);
          yield* finish(f, automated.sessionId);
        }).pipe(Effect.provide(f.context));
      }),
  );
  it.effect(
    "uses the same backend operations for UI and agent creation, configuration and lifecycle controls",
    () =>
      Effect.gen(function* () {
        const f = yield* automationFixture();
        const registry = registryFor(f);
        const admittedOwners: number[] = [];
        const definition = automationDefinition();
        yield* Effect.gen(function* () {
          const automation = yield* automationHandlers["automations.create"]({
            definition: {
              ...definition,
              task: {
                ...definition.task,
                attachments: [{ kind: "text", name: "UI input", text: "User-selected attachment" }],
              },
            },
            initialState: "paused",
          });
          yield* automationHandlers["automations.update"]({
            automationId: automation.id,
            definition: { ...automation.definition, name: "UI-edited brief" },
          });
          expect(admittedOwners).toEqual([7, 7]);
          yield* invoke(registry, "automations.activate", { automationId: automation.id });
          expect(
            (yield* automationHandlers["automations.inspect"]({ automationId: automation.id }))
              .automation.state._tag,
          ).toBe("active");
          yield* invoke(registry, "automations.update", {
            automationId: automation.id,
            changes: { name: "Updated brief" },
          });
          expect((yield* definitions.lookup(automation.id)).definition.task).toEqual(
            automation.definition.task,
          );
          expect((yield* definitions.lookup(automation.id)).definition.name).toBe("Updated brief");
          yield* invoke(registry, "automations.pause", { automationId: automation.id });
          expect((yield* definitions.lookup(automation.id)).state._tag).toBe("paused");
          const receipt = yield* Schema.decodeUnknownEffect(TriggerReceipt)(
            (yield* invoke(registry, "automations.trigger", { automationId: automation.id }))
              .details,
          );
          expect(receipt.result._tag).toBe("started");
          const started = yield* Queue.take(f.started);
          yield* finish(f, started.sessionId);
          yield* invoke(registry, "automations.archive", {
            automationId: automation.id,
            runningSessions: "let-finish",
          });
          expect((yield* definitions.lookup(automation.id)).state._tag).toBe("archived");
          expect(f.records.snapshot().occurrences[0]?.source).toMatchObject({
            _tag: "Manual",
            requestedBySessionId: "ordinary-session",
          });
        }).pipe(
          Effect.provide(f.context),
          Effect.provideService(RendererConnection, {
            connectionId: 7,
            correlationId: "automation-ui-test",
          }),
          Effect.provide(
            Layer.mock(AttachmentUploads, {
              admit: (owner, attachments) => {
                admittedOwners.push(owner);
                return Effect.succeed(attachments);
              },
            }),
          ),
        );
      }),
  );

  it.effect(
    "returns started with a session ID, queued, skipped or blocked rather than a generic success",
    () =>
      Effect.gen(function* () {
        const f = yield* automationFixture();
        const registry = registryFor(f);
        yield* Effect.gen(function* () {
          const automation = yield* definitions.create({
            definition: automationDefinition(),
            initialState: "active",
          });
          const fire = () =>
            invoke(registry, "automations.trigger", { automationId: automation.id }).pipe(
              Effect.map(
                (result) => Schema.decodeUnknownSync(TriggerReceipt)(result.details).result,
              ),
            );
          const first = yield* fire();
          expect(first).toMatchObject({
            _tag: "started",
            sessionId: expect.any(String),
            runId: expect.any(String),
          });
          const started = yield* Queue.take(f.started);
          const skipped = yield* fire();
          expect(skipped).toMatchObject({ _tag: "skipped", reason: expect.any(String) });
          yield* definitions.update({
            automationId: automation.id,
            definition: { ...automation.definition, overlap: "queue" },
          });
          expect((yield* fire())._tag).toBe("queued");
          yield* finish(f, started.sessionId);
          const queued = yield* Queue.take(f.started);
          yield* finish(f, queued.sessionId);
          yield* runs.archive({ automationId: automation.id, runningSessions: "let-finish" });
          expect(yield* fire()).toMatchObject({ _tag: "blocked", reason: expect.any(String) });
        }).pipe(Effect.provide(f.context));
      }),
  );

  it.effect(
    "lists bounded metadata before exact configuration and independently bounded history reads",
    () =>
      Effect.gen(function* () {
        const f = yield* automationFixture();
        const registry = registryFor(f);
        yield* Effect.gen(function* () {
          const secret = "PRIVATE TASK BODY ".repeat(1_000);
          const attachment = "PRIVATE ATTACHMENT BODY ".repeat(1_000);
          const base = automationDefinition();
          const a = yield* definitions.create({
            definition: {
              ...base,
              task: {
                ...base.task,
                prompt: secret,
                attachments: [{ kind: "text", name: "notes.txt", text: attachment }],
              },
            },
            initialState: "active",
          });
          const other = yield* definitions.create({
            definition: automationDefinition({ name: "Second" }),
            initialState: "active",
          });
          const listReceipt = yield* invoke(registry, "automations.list", { limit: 1 });
          const listed = listReceipt.details;
          expect(listReceipt.text).toContain("2 automations; next=1");
          expect(listReceipt.text).toContain(
            "id\tstate\trunning\tqueued\tcontext\tnext\tlast\tname",
          );
          expect(listed).toMatchObject({ total: 2, nextOffset: 1 });
          expect(JSON.stringify(listed)).not.toContain("PRIVATE TASK BODY");
          const inspected = (yield* invoke(registry, "automations.inspect", { automationId: a.id }))
            .details;
          expect(JSON.stringify(inspected)).not.toContain("PRIVATE TASK BODY");
          expect(JSON.stringify(inspected)).not.toContain("PRIVATE ATTACHMENT BODY");
          expect(inspected).toMatchObject({
            automation: {
              definition: {
                task: {
                  promptCharacters: secret.length,
                  attachments: [{ kind: "input", name: "notes.txt" }],
                },
              },
            },
          });
          const page = (yield* invoke(registry, "automations.read-task", {
            automationId: a.id,
            maxChars: 19,
          })).details;
          expect(page).toMatchObject({
            text: secret.slice(0, 19),
            totalChars: secret.length,
            nextOffset: 19,
          });
          yield* runs.trigger(a.id);
          const started = yield* Queue.take(f.started);
          yield* finish(f, started.sessionId);
          const historyReceipt = yield* invoke(registry, "automations.history", {
            automationId: a.id,
            limit: 1,
          });
          const history = historyReceipt.details;
          expect(historyReceipt.text).toContain("1 occurrences");
          expect(historyReceipt.text).toContain(started.sessionId);
          expect(history).toMatchObject({ total: 1, nextOffset: null });
          expect(JSON.stringify(history)).not.toContain("PRIVATE TASK BODY");
          expect(JSON.stringify(history)).not.toContain("PRIVATE ATTACHMENT BODY");
          yield* runs.trigger(other.id);
          const secondRun = yield* Queue.take(f.started);
          yield* finish(f, secondRun.sessionId);
          const global = yield* invoke(registry, "automations.history", { limit: 2 });
          expect(global.details).toMatchObject({ total: 2, nextOffset: null });
          expect(global.text).toContain("id\tautomation\ttrigger");
          expect(global.text).toContain(a.id);
          expect(global.text).toContain(other.id);
          expect(JSON.stringify(global.details)).not.toContain("PRIVATE TASK BODY");
          expect(JSON.stringify(global.details)).not.toContain("PRIVATE ATTACHMENT BODY");
          expect(
            (yield* invoke(registry, "automations.history", { limit: 1 })).details,
          ).toMatchObject({ total: 2, nextOffset: 1 });
          expect(
            (yield* invoke(registry, "automations.history", { offset: 1, limit: 1 })).details,
          ).toMatchObject({ total: 2, nextOffset: null });
          expect(
            (yield* invoke(registry, "automations.history", { query: "Second" })).details,
          ).toMatchObject({ total: 1 });
          expect(
            (yield* invoke(registry, "automations.history", { query: "PRIVATE TASK BODY" }))
              .details,
          ).toMatchObject({ total: 0 });
        }).pipe(Effect.provide(f.context));
      }),
  );
});
