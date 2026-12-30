import * as subagents from "../../../src/domain/subagents/subagents";

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { recoveryRecordFileName } from "../../../src/services/storage/internal/recoveryRecordFiles";
import { join } from "node:path";
import {
  Effect,
  FiberMap,
  Layer,
  ManagedRuntime,
  Predicate,
  RcMap,
  Schedule,
  Stream,
  Schema,
  SubscriptionRef,
} from "effect";
import { setResolved } from "../../../src/domain/project-sessions/projectSessionUserLifecycle";
import { inspect } from "../../../src/domain/project-sessions/projectSessionMetadata";
import { observeWorker } from "../../../src/domain/subagents/subagentObservation";
import { abort } from "../../../src/domain/subagents/subagentLifetime";
import { submitUserInput } from "../../../src/domain/subagents/subagentInputs";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { SessionFamilyStorageError } from "../../../src/contracts/storage/session-family-storage-errors";

import { makeSubagentParent } from "../../../src/domain/subagents/subagentControl";
import { acquireOptions as projectOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import { acquireOptions as chatOptions } from "../../../src/domain/cake-chats/cakeChatRuntime";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { TaskInputStorage } from "../../../src/services/storage/TaskInputStorage";
import { SubagentCoordinator } from "../../../src/services/subagents/SubagentCoordinator";
import { SubagentStorage } from "../../../src/services/storage/SubagentStorage";
import { SessionCoordination } from "../../../src/services/session-catalogs/SessionCoordination";
import { MessageListResult } from "../../../src/contracts/conversations/message-reference";
import { SubagentResult } from "../../../src/contracts/subagents/subagent-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import * as cakeChatTargets from "../../../src/domain/cake-chats/cakeChatTargets";
import { encodeCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { acquireTarget } from "../../../src/domain/project-sessions/projectSessionOperations";
import * as recovery from "../../../src/domain/project-sessions/runtimeRecovery";
import {
  makeApplicationStorageLive,
  ApplicationStorage,
} from "../../../src/services/storage/ApplicationStorage";
import { RuntimeRecoveryStorage } from "../../../src/services/storage/RuntimeRecoveryStorage";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { BootstrapLive } from "../../../src/main/BootstrapLive";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";

const home = process.env.CAKE_HOME;
assert.ok(home);
const mode = process.argv[2];
const surface = process.argv[3];
const worker = surface?.startsWith("worker-");
const globalChat = surface === "global" || surface === "worker-global";
const reportText = encodeCrossSessionMessage("Carry out this assignment once", {
  version: 1,
  messageId: "20000000-0000-4000-8000-000000000002",
  threadId: "20000000-0000-4000-8000-000000000003",
  sequence: 1,
  expectsResponse: false,
  sender: { sessionId: "sender-session", title: "Sender", kind: "project-session" },
});
const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
const project = join(home, "project");
const sessionId = globalChat
  ? CAKE_CHAT_SESSION_ID
  : surface === "project-chat"
    ? projectChatSessionId(project)
    : "20000000-0000-4000-8000-000000000001";
/** Resolve parks undelivered reports: kept as evidence, no longer eligible for delivery. */
const savedReports = Effect.fn("fixture.savedReports")(function* (target: {
  sessionId: string;
  workingDirectory: string;
}) {
  const state = yield* (yield* SessionFamilyStorage).state();
  const deliverable = state.deferredReferences ?? [];
  if (!(yield* inspect(target)).resolved) return deliverable;
  assert.deepEqual(deliverable, []);
  return state.retainedResolution?.deferredReferences ?? [];
});
await mkdir(project, { recursive: true });
if (mode?.startsWith("start"))
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* (yield* ApplicationStorage).save({
        ...defaultApplicationState(),
        ...(worker
          ? {
              cakeChatPreferences: { instructions: "" },
              utilityModel: {
                provider: "restart-fixture",
                modelId: "fixture",
                thinkingLevel: "off" as const,
              },
            }
          : {}),
        projects: [
          {
            path: project,
            name: "Restart fixture",
            addedAt: "2026-01-01T00:00:00.000Z",
            lastOpenedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      });
    }).pipe(
      Effect.provide(
        makeApplicationStorageLive(paths.state, paths.prompts).pipe(Layer.provide(BootstrapLive)),
      ),
    ),
  );
// An obsolete selectable-session record must not shadow the interrupted Durable
// conversation, even when it points to an integration that isn't installed.
if (mode === "recover" && (surface === "global" || surface === "project-chat")) {
  const directory = join(paths.state, "session-bindings");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, recoveryRecordFileName(sessionId)),
    JSON.stringify({
      version: 1,
      data: {
        sessionId,
        integration: "missing",
        nativeRef: "stale",
        workingDirectory: project,
        sessionDirectory: paths.piSessions,
        createdAt: 1,
      },
    }),
  );
}
const runtime = ManagedRuntime.make(
  makeBackendLive({ paths, homeDirectory: home }, () => Layer.empty),
);
const configuration = {
  provider: "restart-fixture",
  modelId: "fixture",
  thinkingLevel: "off" as const,
  fastMode: false,
};
const location = {
  projectPath: project,
  projectName: "Restart fixture",
  workingDirectory: project,
  sessionDirectory: paths.piSessions,
  resolvedSessionDirectory: paths.piResolvedSessions,
};
try {
  await runtime.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        if (mode === "health") {
          yield* ApplicationState;
          const issue = yield* Effect.gen(function* () {
            if (surface === "coordination") yield* (yield* SessionCoordination).checkStorage();
            else if (surface === "workers") yield* (yield* SubagentStorage).list();
            else yield* (yield* RuntimeRecoveryStorage).list();
          }).pipe(Effect.result);
          assert.equal(issue._tag, "Failure");
          if (issue._tag === "Failure")
            console.log(
              JSON.stringify({ marker: "backend-available", issue: issue.failure.message }),
            );
          return;
        }
        // Production RPC admission waits for restart recovery; direct domain calls must too,
        // or a resuming prompt can race recovery restoring the held queue.
        yield* (yield* BackendRecovery).awaitReady();
        if (mode === "follow-up-canceled-waiting-worker") {
          const coordinator = yield* SubagentCoordinator;
          const [saved] = yield* coordinator.storage.list();
          assert.ok(saved);
          yield* submitUserInput({
            parentSessionId: sessionId,
            handleId: saved.handleId,
            text: "Human follow-up after the cancel",
            renderUserMessageAsMarkdown: false,
          });
          const result = yield* Schema.decodeUnknownEffect(SubagentResult)(
            yield* subagents.wait(sessionId, saved.handleId),
          );
          console.log(
            JSON.stringify({
              marker: "canceled-waiting-worker-started",
              handleId: saved.handleId,
              privateSessionId: saved.privateSessionId,
              status: result.status,
              users: result.parts.flatMap((part) =>
                Predicate.isObject(part) && part.kind === "text" && part.role === "user"
                  ? [part.text]
                  : [],
              ),
            }),
          );
          return;
        }
        if (
          mode === "resolve-aborted-worker" ||
          mode === "follow-up-aborted-worker" ||
          mode === "inspect-abort-report"
        ) {
          const coordinator = yield* SubagentCoordinator;
          const journal = yield* RuntimeRecoveryStorage;
          const target = { sessionId, workingDirectory: project };
          const parentBefore = yield* journal.get(sessionId);
          const [saved] = yield* coordinator.storage.list();
          const [historyBefore] = yield* coordinator.storage.history.list();
          const owner = saved ?? historyBefore;
          assert.ok(owner);
          const privateBefore = yield* journal.get(owner.privateSessionId);
          if (mode === "resolve-aborted-worker") {
            yield* setResolved(target, true);
            assert.equal((yield* inspect(target)).resolved, true);
            assert.deepEqual(yield* coordinator.storage.list(), []);
            assert.equal(
              (yield* coordinator.storage.history.get(owner.handleId))?.status,
              "aborted",
            );
            assert.equal(
              (yield* coordinator.storage.history.get(owner.handleId))?.error,
              "Subagent aborted",
            );
          } else if (mode === "follow-up-aborted-worker") {
            yield* submitUserInput({
              parentSessionId: sessionId,
              handleId: owner.handleId,
              text: "Human follow-up after interrupted abort",
              renderUserMessageAsMarkdown: false,
            }).pipe(Effect.timeout("5 seconds"));
            yield* FiberMap.awaitEmpty(coordinator.fibers);
            const result = yield* Schema.decodeUnknownEffect(SubagentResult)(
              yield* subagents.wait(sessionId, owner.handleId),
            );
            assert.equal(result.status, "complete");
            assert.match(JSON.stringify(result.parts), /Human follow-up after interrupted abort/);
            assert.doesNotMatch(JSON.stringify(result.parts), /Never run this queued input/);
            assert.deepEqual((yield* journal.get(owner.privateSessionId))?.inputs, []);
          }
          if (mode !== "inspect-abort-report") {
            assert.equal(saved?.status, "aborted");
            assert.equal(saved?.completionDisposition, "notified");
            assert.deepEqual(saved?.pendingInputs, []);
            assert.equal(privateBefore?.state, "stopped");
            assert.deepEqual(privateBefore?.inputs, []);
            assert.equal(privateBefore?.canceledInputIds?.length, 2);
            assert.deepEqual(yield* journal.get(sessionId), parentBefore);
          }
          const updates = yield* observeWorker({
            parentSessionId: sessionId,
            handleId: owner.handleId,
          });
          const activity = yield* Stream.runHead(updates);
          assert.equal(activity._tag, "Some");
          if (activity._tag === "Some") {
            assert.match(JSON.stringify(activity.value?.parts), /Investigate this evidence once/);
            assert.doesNotMatch(
              JSON.stringify(activity.value?.parts),
              /Never run this queued input/,
            );
          }
          const reports = yield* savedReports(target);
          assert.equal(reports.length, 1);
          assert.equal(reports[0]?.recipientSessionId, sessionId);
          assert.equal(reports[0]?.source?.handleId, owner.handleId);
          assert.equal(reports[0]?.source?.status, "aborted");
          assert.equal(reports[0]?.text, "Subagent aborted: Subagent aborted");
          console.log(
            JSON.stringify({
              marker: "interrupted-worker-abort-recovered",
              handleId: owner.handleId,
              privateSessionId: owner.privateSessionId,
              reportId: reports[0]?.id,
            }),
          );
          return;
        }
        if (mode === "resolve-stopped-worker" || mode === "inspect-resolved-worker") {
          const coordinator = yield* SubagentCoordinator;
          yield* FiberMap.awaitEmpty(coordinator.fibers);
          const journal = yield* RuntimeRecoveryStorage;
          const target = { sessionId, workingDirectory: project };
          assert.equal((yield* journal.get(sessionId))?.state, "stopped");
          if (mode === "resolve-stopped-worker") {
            const [saved] = yield* coordinator.storage.list();
            assert.ok(saved);
            assert.equal(saved.status, "complete");
            assert.equal(saved.completionDisposition, "notified");
            assert.deepEqual(saved.pendingInputs, []);
            yield* setResolved(target, true);
          }
          assert.equal((yield* inspect(target)).resolved, true);
          assert.deepEqual(yield* coordinator.storage.list(), []);
          assert.deepEqual((yield* journal.get(sessionId))?.inputs, []);
          const reports = yield* savedReports(target);
          assert.equal(reports.length, 1);
          assert.equal(reports[0]?.recipientSessionId, sessionId);
          assert.match(reports[0]?.text ?? "", /Worker finished/);
          assert.equal(reports[0]?.source?.status, "complete");
          const history = yield* coordinator.storage.history.list();
          assert.equal(history.length, 1);
          const [released] = history;
          assert.ok(released);
          const updates = yield* observeWorker({
            parentSessionId: sessionId,
            handleId: released.handleId,
          });
          const activity = yield* Stream.runHead(updates);
          assert.equal(activity._tag, "Some");
          if (activity._tag === "Some") {
            assert.equal(activity.value?.resolved, true);
            assert.equal(activity.value?.status, "complete");
            assert.match(JSON.stringify(activity.value?.parts), /Worker finished/);
          }
          console.log(
            JSON.stringify({
              marker: "worker-resolved-with-report",
              handleId: released.handleId,
              privateSessionId: released.privateSessionId,
            }),
          );
          return;
        }
        const start = mode?.startsWith("start") ?? false;
        // With no default preset, a new Project Session needs its model at creation.
        const handle =
          globalChat || surface === "project-chat"
            ? yield* cakeChatTargets.acquireAvailable(sessionId)
            : yield* acquireTarget(location, sessionId, start, start ? configuration : undefined);
        if (mode?.startsWith("start")) {
          yield* handle.applyConfiguration(configuration);
          if (worker) {
            yield* handle.prompt("Seed parent once");
            yield* handle.snapshot().pipe(
              Effect.flatMap((snapshot) =>
                snapshot.parts.some(
                  (part) =>
                    part.kind === "text" &&
                    part.role === "assistant" &&
                    part.text === "Parent ready",
                )
                  ? Effect.void
                  : Effect.fail("waiting for parent seed"),
              ),
              // test-time: process — Observe the persisted parent seed before a real backend restart.
              Effect.retry(Schedule.spaced("10 millis")),
              Effect.timeout("15 seconds"),
            );
            const options = globalChat
              ? yield* chatOptions({
                  configuration: yield* CakeChatConfiguration,
                  target: { sessionId },
                  newSession: false,
                })
              : yield* projectOptions({ location, sessionId, newSession: false });
            const parent = makeSubagentParent(
              options,
              sessionId,
              options.runtime.cwd,
              (effect, signal) => runtime.runPromise(effect, { signal }),
            );
            const references = yield* (yield* TaskInputStorage).isolate(sessionId, [
              { kind: "text", name: "private-evidence.txt", text: "PRIVATE_ATTACHMENT_EVIDENCE" },
            ]);
            const source = options.runtime.messageReferenceControl;
            assert.ok(source);
            const messages = yield* Schema.decodeUnknownEffect(MessageListResult)(
              yield* Effect.promise(() =>
                source.list({ sessionId, roles: ["user"] }, new AbortController().signal),
              ),
            );
            const ref = messages.messages[0]?.ref;
            assert.ok(ref);
            const startWorker = subagents.start(
              {
                task: "Investigate this evidence once",
                model: {
                  prefer: "exact",
                  provider: "restart-fixture",
                  modelId: "fixture",
                  thinkingLevel: "off",
                },
                ...(globalChat ? { projectPath: project } : {}),
                inputRefs: references.map((item) => item.id),
                messageRefs: [ref],
              },
              parent,
            );
            if (mode === "start-canceled-waiting-worker") {
              const coordinator = yield* SubagentCoordinator;
              const slot = yield* RcMap.get(coordinator.slots, project);
              // Other workers of this folder take every place.
              yield* slot.take(4);
              const { handleId } = yield* startWorker;
              yield* abort(sessionId, handleId);
              yield* FiberMap.awaitEmpty(coordinator.fibers);
              console.log("restart-fixture-accepted");
              return yield* Effect.never;
            }
            const started = yield* mode === "start-stopped-worker-report"
              ? Effect.gen(function* () {
                  // Reproduce a checkpoint left by the old delivery path: the worker
                  // settles but committing its report fails before the process dies.
                  const families = yield* SessionFamilyStorage;
                  return yield* startWorker.pipe(
                    Effect.provideService(SessionFamilyStorage, {
                      ...families,
                      deferReferenceNotice: () =>
                        Effect.fail(
                          new SessionFamilyStorageError({
                            operation: "deferReferenceNotice",
                            message: "Injected stopped-worker report write failure",
                          }),
                        ),
                    }),
                  );
                })
              : startWorker;
            if (
              mode === "start-busy-report" ||
              mode === "start-aborting-worker" ||
              mode === "start-followed-up-worker"
            ) {
              const coordinator = yield* SubagentCoordinator;
              yield* SubscriptionRef.changes(coordinator.state).pipe(
                Stream.filter((state) =>
                  [...state.handles.values()].some((handle) =>
                    handle.parts.some(
                      (part) =>
                        typeof part === "object" &&
                        part !== null &&
                        "kind" in part &&
                        part.kind === "text" &&
                        "text" in part &&
                        String(part.text).includes("Working on private evidence"),
                    ),
                  ),
                ),
                Stream.runHead,
              );
            }
            if (mode === "start-followed-up-worker")
              yield* submitUserInput({
                parentSessionId: sessionId,
                handleId: started.handleId,
                text: "Follow-up question once",
                renderUserMessageAsMarkdown: false,
              });
            if (mode === "start-aborting-worker") {
              yield* submitUserInput({
                parentSessionId: sessionId,
                handleId: started.handleId,
                text: "Never run this queued input",
                renderUserMessageAsMarkdown: false,
              });
              const coordinator = yield* SubagentCoordinator;
              const journal = yield* RuntimeRecoveryStorage;
              console.log("restart-fixture-accepted");
              // Execute the production abort, allowing its exact intermediate checkpoint
              // to reach disk, but kill the process before the native Stop call.
              yield* abort(sessionId, started.handleId).pipe(
                Effect.provideService(SubagentCoordinator, {
                  ...coordinator,
                  storage: {
                    ...coordinator.storage,
                    update: (record) =>
                      Effect.gen(function* () {
                        yield* coordinator.storage.update(record);
                        if (record.handleId !== started.handleId || record.status !== "aborted")
                          return;
                        const intent = yield* journal
                          .get(record.privateSessionId)
                          .pipe(Effect.orDie);
                        assert.equal(record.pendingInputs.length, 2);
                        assert.equal(intent?.state, "active");
                        assert.deepEqual(
                          intent?.inputs.map((input) => input.turnId),
                          record.pendingInputs.map((input) => input.turnId),
                        );
                        console.log("restart-fixture-abort-checkpoint");
                        return yield* Effect.never;
                      }),
                  },
                }),
              );
              return;
            }
            if (mode === "start-busy-report") {
              const coordinator = yield* SubagentCoordinator;
              yield* handle.prompt("Keep the parent busy while the worker completes");
              const completed = yield* coordinator.storage.list().pipe(
                Effect.flatMap((records) => {
                  const record = records.find(
                    (worker) =>
                      worker.status === "complete" && worker.completionDisposition === "notified",
                  );
                  return record
                    ? Effect.succeed(record)
                    : Effect.fail("waiting for durable queued report");
                }),
                // test-time: process — Wait for the queued report to be durable before killing the backend.
                Effect.retry(Schedule.spaced("10 millis")),
                Effect.timeout("15 seconds"),
              );
              const parentSnapshot = yield* handle.snapshot();
              assert.equal(parentSnapshot.streaming, true);
              const parentIntent = yield* (yield* RuntimeRecoveryStorage).get(sessionId);
              assert.ok(
                parentIntent?.inputs.some(
                  (input) =>
                    input.turnId === completed.completionId &&
                    input.delivery === "follow-up" &&
                    input.internal?._tag === "SubagentCompletion",
                ),
              );
              // Admission acknowledges a report before the busy parent consumes it.
              // Inject a lost acknowledgement on disk, rather than racing the transient
              // notifying state, so restart must deduplicate the already-queued report.
              yield* coordinator.storage.update({
                ...completed,
                completionDisposition: "notifying",
              });
              console.log("restart-fixture-report-pending");
            }
            if (mode === "start-stopped-worker-report") yield* handle.abort({ by: "user" });
            console.log("restart-fixture-accepted");
            if (mode === "start-stopped-worker-report") {
              const coordinator = yield* SubagentCoordinator;
              yield* FiberMap.awaitEmpty(coordinator.fibers);
              const [saved] = yield* coordinator.storage.list();
              assert.ok(saved);
              assert.equal(saved.status, "complete");
              assert.equal(saved.completionDisposition, "notifying");
              assert.deepEqual(saved.pendingInputs, []);
              console.log("restart-fixture-report-pending");
            }
            yield* Effect.promise(
              () => new Promise<void>((resolve) => process.once("message", () => resolve())),
            );
            return;
          }
          yield* handle.prompt(
            mode === "start-report" ? reportText : "Carry out this assignment once",
          );
          if (mode === "start-queued" || mode === "start-stopped")
            yield* handle.followUp("Queued assignment once");
          console.log("restart-fixture-accepted");
          if (mode === "start-stopped") {
            yield* Effect.promise(
              () => new Promise<void>((resolve) => process.once("message", () => resolve())),
            );
            yield* handle.abort({ by: "user" });
            console.log("restart-fixture-stopped");
          }
          yield* Effect.promise(
            () => new Promise<void>((resolve) => process.once("message", () => resolve())),
          );
          return;
        }
        if (worker) {
          const coordinator = yield* SubagentCoordinator;
          const record = yield* coordinator.storage.list().pipe(
            Effect.flatMap((records) =>
              records[0]?.status === "complete" && records[0]?.completionDisposition === "notified"
                ? Effect.succeed(records[0])
                : Effect.fail("waiting for worker recovery"),
            ),
            // test-time: process — Read the recovery journal written by the resumed worker.
            Effect.retry(Schedule.spaced("10 millis")),
            Effect.timeout("15 seconds"),
          );
          // Admission acknowledges a report before the parent's turn shows it. Leaving during that
          // turn would also make the next start run it again.
          yield* (yield* RuntimeRecoveryStorage).get(sessionId).pipe(
            Effect.flatMap((intent) =>
              intent?.state === "complete" && intent.inputs.length === 0
                ? Effect.void
                : Effect.fail("waiting for the parent to answer the report"),
            ),
            // test-time: process — Observe the restored parent's reply in its transcript.
            Effect.retry(Schedule.spaced("10 millis")),
            Effect.timeout("15 seconds"),
          );
          // Inspecting the worker is explicit demand; terminal workers stay lazy at startup.
          const result = yield* Schema.decodeUnknownEffect(SubagentResult)(
            yield* subagents.wait(sessionId, record.handleId),
          );
          const answers = (result.earlierAnswers ?? []).map(({ text }) => text);
          const reports = (yield* handle.snapshot()).parts.filter(
            (part) =>
              (part.kind === "context" || part.kind === "text") &&
              part.text.startsWith("Background subagent complete:") &&
              answers.every((answer) => part.text.includes(answer)),
          );
          const restored = (yield* SubscriptionRef.get(coordinator.state)).handles.get(
            record.handleId,
          );
          assert.ok(restored?.runtimeHandle);
          const reference = record.inputReferences[0];
          const ref = record.messageReferences[0];
          const attachmentAccess = restored.attachmentAccess;
          const messageAccess = restored.messageAccess;
          assert.ok(reference && ref && attachmentAccess && messageAccess);
          const attachment = yield* Effect.promise(() =>
            attachmentAccess.control.read(
              { reference: reference.id },
              new AbortController().signal,
            ),
          );
          const message = yield* Effect.promise(() =>
            messageAccess.control.read({ ref }, new AbortController().signal),
          );
          const denied = yield* Effect.result(
            Effect.tryPromise(() =>
              messageAccess.control.read(
                { ref: ref + "-not-forwarded" },
                new AbortController().signal,
              ),
            ),
          );
          const snapshot = yield* restored.runtimeHandle.snapshot();
          console.log(
            JSON.stringify({
              marker: "private-worker-result",
              handleId: record.handleId,
              privateSessionId: record.privateSessionId,
              status: record.status,
              disposition: record.completionDisposition,
              inputs: record.pendingInputs.length,
              users: snapshot.parts.filter((part) => part.kind === "text" && part.role === "user")
                .length,
              attachmentReadable: JSON.stringify(attachment).includes(
                "PRIVATE_ATTACHMENT_EVIDENCE",
              ),
              messageReadable: JSON.stringify(message).includes("Seed parent once"),
              unforwardedDenied: denied._tag === "Failure",
              earlierAnswers: answers,
              parentReports: reports.length,
            }),
          );
          return;
        }
        if (mode === "inspect-duplicate") yield* handle.prompt(reportText);
        if (mode === "continue") yield* handle.prompt("Continue after stop");
        if (mode === "recover" || mode === "recover-queued" || mode === "continue") {
          yield* handle.updates.pipe(
            Stream.filter((update) => {
              const snapshot =
                update._tag === "Snapshot"
                  ? update.snapshot
                  : update.event.type === "snapshot-updated"
                    ? update.event.snapshot
                    : undefined;
              return Boolean(
                snapshot &&
                !snapshot.streaming &&
                snapshot.parts.some(
                  (part) =>
                    part.kind === "text" &&
                    part.role === "assistant" &&
                    part.text === "Recovered once",
                ),
              );
            }),
            Stream.runHead,
            Effect.timeout("15 seconds"),
          );
          // Repeated startup must neither fork another loop nor duplicate a completed answer.
          yield* recovery.initialize();
        }
        const storage = yield* RuntimeRecoveryStorage;
        const application = yield* ApplicationState;
        const records = yield* storage.list().pipe(
          Effect.flatMap((records) =>
            mode === "inspect-stopped" ||
            (records.find((item) => item.sessionId === sessionId)?.state === "complete" &&
              (globalChat ||
                surface === "project-chat" ||
                application.snapshot().unreadSessionIds.includes(sessionId)))
              ? Effect.succeed(records)
              : Effect.fail("waiting for durable settlement"),
          ),
          // test-time: process — Wait for committed settlement on disk before terminating Cake.
          Effect.retry(Schedule.spaced("10 millis")),
          Effect.timeout("15 seconds"),
        );
        const record = records.find((item) => item.sessionId === sessionId);
        const status = yield* (yield* CakeSessionRuntimes).currentStatus({
          sessionId,
          workingDirectory: project,
          sessionDirectory: record?.sessionDirectory ?? paths.piSessions,
        });
        console.log(
          JSON.stringify({
            marker: "restart-fixture-result",
            state: record?.state,
            ...(record?.state === "blocked" ? { recoveryIssue: Boolean(record.issue) } : null),
            inputs: record?.inputs.length,
            streaming: status?.streaming,
            outcome: status?.latestTurnOutcome,
            unread: (yield* ApplicationState).snapshot().unreadSessionIds.includes(sessionId),
            recoveryNotice: (yield* handle.snapshot()).parts.some(
              (part) => part.kind === "notice" && part.id === "restart-recovery",
            ),
            users: (yield* handle.snapshot()).parts.filter(
              (part) => part.kind === "text" && part.role === "user" && !part.deliveryState,
            ).length,
          }),
        );
      }),
    ),
  );
} finally {
  await runtime.dispose();
}
