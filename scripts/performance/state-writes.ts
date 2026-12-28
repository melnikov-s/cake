import { NodeChildProcessSpawner, NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Effect, FileSystem, Layer } from "effect";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import {
  setProjectSessionLabels,
  setProjectWorkflowSessionDetails,
  setSessionUnread,
  touchProject,
} from "../../src/domain/application/application";
import * as todos from "../../src/domain/projects/projectTodos";
import { emptyProjectTodos, type ProjectTodo } from "../../src/contracts/projects/project-todos";
import { diskWriteLedger } from "../../src/services/diagnostics/disk-write-ledger";
import { readProcessUsage } from "../../src/services/diagnostics/process-usage";
import { ApplicationState } from "../../src/services/storage/ApplicationState";
import { makeApplicationStorageLive } from "../../src/services/storage/ApplicationStorage";
import {
  makeSessionFamilyStorageLive,
  SessionFamilyStorage,
} from "../../src/services/storage/SessionFamilyStorage";

// December 28: 1,987 writes of a 7.94 MB session-families.json and 1,114 of a 3.52 MB
// application.json. The records below are generated, sized to give files of that size.
const scale = Number(process.argv[2] ?? 1);
const FAMILY_WRITES = Math.round(1_987 * scale);
const APPLICATION_UPDATES = Math.round(1_114 * scale);
const now = "2026-12-28T10:00:00.000Z";
const project = "/Users/someone/dev/project";
const chat = `project-chat:${"b8".repeat(32)}`;
const id = (kind: number, index: number) =>
  `${kind}0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const prose = (length: number) =>
  "Checked the change, ran the focused tests and recorded what remains open. "
    .repeat(Math.ceil(length / 74))
    .slice(0, length)
    .trim();
const worktree = (index: number) => `/Users/someone/dev/.cake-worktrees/task-${index}`;

const purpose = (index: number) => ({
  sessionId: id(1, index),
  projectPath: project,
  purpose: "delegated" as const,
  createdPurpose: "delegated" as const,
});
const spawn = (index: number) => ({
  sessionId: id(1, index),
  title: `Task ${index} with a title of ordinary length`,
  projectPath: project,
  workingDirectory: worktree(index),
  requester: { sessionId: chat, kind: "cake-chat" as const, title: "project / Project Chat" },
  reportDelivered: false,
  handoffSettled: false,
  launchedAt: now,
  resultDelivery: "reply" as const,
});
const completion = (index: number, turnId: string) => ({
  id: turnId,
  coordinatorSessionId: chat,
  sessionId: id(1, index),
  title: `Task ${index} with a title of ordinary length`,
  resultText: prose(1_900),
  summary: prose(400),
  reportedAt: now,
  kind: "ready" as const,
});
const request = (index: number, turnId: string) => ({
  readyToMerge: true,
  projectPath: project,
  id: turnId,
  sessionId: id(1, index),
  workspacePath: worktree(index),
  coordinatorSessionId: chat,
  epoch: id(5, 0),
  runId: id(5, 1),
  commit: "a".repeat(40),
  state: "pending" as const,
});
const SESSIONS = 2_292;
const familyDocument = {
  families: Array.from({ length: 200 }, (_, index) => ({
    familyId: id(2, index),
    parentSessionId: id(3, index),
    projectPath: project,
    workingDirectory: project,
    createdAt: now,
    children: [
      {
        sessionId: id(4, index),
        parentSessionId: id(3, index),
        requestId: id(6, index),
        workingDirectory: worktree(index),
        createdAt: now,
      },
    ],
  })),
  turns: [],
  sessionPurposes: Array.from({ length: SESSIONS }, (_, index) => purpose(index)),
  spawnedSessions: Array.from({ length: SESSIONS }, (_, index) => ({
    ...spawn(index),
    reportDelivered: true,
    handoffSettled: true,
  })),
  completionInbox: Array.from({ length: SESSIONS }, (_, index) => ({
    ...completion(index, `saved-${index}`),
    closed: true,
  })),
  autoMergeRequests: Array.from({ length: SESSIONS / 3 }, (_, index) => ({
    ...request(index, `saved-${index}`),
    state: "landed",
    settledAt: now,
  })),
};

const label = (index: number) => ({
  id: id(7, index),
  name: `Label ${index}`,
  color: "blue" as const,
});
const todo = (index: number): ProjectTodo => ({
  id: id(8, index),
  title: `To-do ${index} with a title of ordinary length`,
  description: prose(1_340),
  status: prose(300),
  revision: 1,
  state: "open",
  associations: [
    { kind: "session", sessionId: id(1, index), title: `Task ${index} with an ordinary title` },
  ],
});
const applicationDocument = {
  ...defaultApplicationState(),
  globalSessionLabels: [label(0), label(1)],
  unreadSessionIds: Array.from({ length: 40 }, (_, index) => id(1, index)),
  projects: [
    {
      path: project,
      name: "Project",
      addedAt: now,
      lastOpenedAt: now,
      workflow: {
        labels: [label(2)],
        assignments: Array.from({ length: SESSIONS }, (_, index) => ({
          sessionId: id(1, index),
          labelIds: [id(7, index % 3)],
        })),
        sessionDetails: Array.from({ length: SESSIONS }, (_, index) => ({
          sessionId: id(1, index),
          model: { provider: "anthropic", modelId: "claude-opus", name: "Claude Opus" },
          description: prose(230),
        })),
      },
      todos: { ...emptyProjectTodos(), items: Array.from({ length: 900 }, (_, i) => todo(i)) },
    },
  ],
};

const totals = () => {
  const files = new Map<string, { bytes: number; writes: number }>();
  for (const [file, bytes, writes] of diskWriteLedger.save().flatMap((bucket) => bucket.files)) {
    const total = files.get(file) ?? { bytes: 0, writes: 0 };
    files.set(file, { bytes: total.bytes + bytes, writes: total.writes + writes });
  }
  return files;
};
/** Writes to one document: its snapshots and, if it has one, its journal. */
const writesOf = (name: string) =>
  [...totals()]
    .filter(([file]) => file.split("/").at(-1)!.startsWith(name))
    .reduce((sum, [, { writes }]) => sum + writes, 0);
const systemBytes = readProcessUsage([process.pid]).pipe(
  Effect.map((reading) => reading?.processes[0]?.bytesWritten ?? 0),
);

/** One delegated task from launch to landing, as Cake records it: one write per call. */
const taskLifecycle = (storage: SessionFamilyStorage["Service"], index: number) => {
  const turnId = `turn-${index}`;
  const report = { outcome: "result" as const, text: prose(1_800) };
  const { resultText: _, kind: __, ...digest } = completion(index, turnId);
  return [
    storage.registerPurpose(purpose(index)),
    storage.registerSpawn(spawn(index)),
    storage.recordTurn({
      sessionId: id(1, index),
      senderSessionId: chat,
      turnId,
      requestMessageId: id(1, index),
      threadId: id(1, index),
      reported: false,
      resultDelivery: "reply",
    }),
    storage.recordReport(turnId, report),
    storage.recordAutoMerge(request(index, turnId)),
    storage.settleTurn(turnId, "complete", report),
    storage.recordCompletion(completion(index, turnId), { ...digest, status: "completed" }),
    storage.saveUpdateBatch({ recipientSessionId: chat, openedAt: now, dueAt: now }),
    storage.markNoticeAttempt(turnId, `delivery-${index}`),
    storage.completeNotice(turnId),
    storage.removeDigest([turnId]),
    storage.closeUpdateBatch(chat),
    storage.updateAutoMerge(turnId, "ready"),
    storage.updateAutoMerge(turnId, "landing", "Landing"),
    storage.updateAutoMerge(turnId, "landed", "Merged"),
    storage.closeResolvedCompletions([id(1, index)]),
  ];
};

/** One turn of a session that is linked to a to-do. The last call changes nothing. */
const sessionTurn = (index: number) => {
  const sessionId = id(1, index % SESSIONS);
  const item = id(8, index % 900);
  return [
    setSessionUnread(sessionId, true),
    Effect.gen(function* () {
      const { revision } = yield* todos.read(project, item);
      yield* todos.update(project, {
        id: item,
        expectedRevision: revision,
        status: `Progress ${index}: ${prose(250)}`,
      });
    }),
    setProjectWorkflowSessionDetails(project, {
      sessionId,
      model: { provider: "anthropic", modelId: "claude-opus", name: "Claude Opus" },
      description: prose(200 + (index % 30)),
    }),
    setProjectSessionLabels(project, sessionId, [id(7, (index + 1) % 3)]),
    touchProject(project, new Date(Date.parse(now) + index * 1_000).toISOString()),
    ...(index % 5
      ? []
      : [
          Effect.gen(function* () {
            const { revision } = yield* todos.read(project, item);
            yield* todos.update(project, { id: item, expectedRevision: revision, state: "done" });
          }),
        ]),
    setSessionUnread(sessionId, false),
    setSessionUnread(sessionId, false),
  ];
};

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(2)} MB`;
const measure = Effect.fnUntraced(function* <R>(
  name: string,
  directory: string,
  use: Effect.Effect<number, unknown, R>,
) {
  const before = totals();
  const systemBefore = yield* systemBytes;
  const started = performance.now();
  const updates = yield* use;
  const elapsed = performance.now() - started;
  const system = (yield* systemBytes) - systemBefore;
  console.log(`\n${name}: ${updates} updates, ${(elapsed / updates).toFixed(1)} ms each`);
  let counted = 0;
  for (const [file, { bytes, writes }] of totals()) {
    const earlier = before.get(file) ?? { bytes: 0, writes: 0 };
    if (writes === earlier.writes) continue;
    counted += bytes - earlier.bytes;
    console.log(
      `  ${file.split("/").at(-1)}: ${mb(bytes - earlier.bytes)} in ${writes - earlier.writes} writes`,
    );
  }
  console.log(`  Counted by Cake: ${mb(counted)}. Counted by macOS: ${mb(system)}`);
  for (const file of yield* Effect.promise(() => readdir(directory)))
    console.log(
      `  On disk: ${file} ${mb((yield* Effect.promise(() => stat(join(directory, file)))).size)}`,
    );
});

const root = await mkdtemp(join(tmpdir(), "cake-state-writes-"));
const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
try {
  const families = join(root, "families");
  const application = join(root, "application");
  // A new Layer each time, so that a restart reads the files again.
  const storage = () => makeSessionFamilyStorageLive(join(families, "session-families.json"));
  const state = () =>
    ApplicationState.layer.pipe(
      Layer.provide(makeApplicationStorageLive(application, join(root, "prompts"))),
    );
  await Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(families);
      yield* fs.makeDirectory(application);
      // As the version before this change left them.
      yield* Effect.promise(() =>
        writeFile(
          join(families, "session-families.json"),
          `${JSON.stringify({ version: 13, data: familyDocument })}\n`,
        ),
      );
      yield* Effect.promise(() =>
        writeFile(
          join(application, "application.json"),
          `${JSON.stringify({ version: 12, data: applicationDocument }, null, 2)}\n`,
        ),
      );
      for (const directory of [families, application])
        for (const file of yield* fs.readDirectory(directory))
          console.log(
            `${file} at the start: ${mb((yield* Effect.promise(() => stat(join(directory, file)))).size)}`,
          );

      let saved: unknown;
      yield* measure(
        "Session records",
        families,
        Effect.gen(function* () {
          const records = yield* SessionFamilyStorage;
          const start = writesOf("session-families");
          for (let index = SESSIONS; ; index++)
            for (const update of taskLifecycle(records, index)) {
              yield* update;
              const written = writesOf("session-families") - start;
              if (written < FAMILY_WRITES) continue;
              saved = yield* records.state();
              return written;
            }
        }).pipe(Effect.provide(storage())),
      );
      let started = performance.now();
      const records = yield* Effect.gen(function* () {
        return yield* (yield* SessionFamilyStorage).state();
      }).pipe(Effect.provide(storage()));
      console.log(`  First read after a restart: ${(performance.now() - started).toFixed(0)} ms`);
      assert.deepEqual(records, saved);

      yield* measure(
        "Application state",
        application,
        Effect.gen(function* () {
          const owner = yield* ApplicationState;
          yield* owner.initialize();
          let updates = 0;
          for (let index = 0; ; index++)
            for (const update of sessionTurn(index)) {
              yield* update;
              if (++updates < APPLICATION_UPDATES) continue;
              saved = owner.snapshot();
              return updates;
            }
        }).pipe(Effect.provide(state())),
      );
      started = performance.now();
      const reopened = yield* Effect.gen(function* () {
        return yield* (yield* ApplicationState).initialize();
      }).pipe(Effect.provide(state()));
      console.log(`  First read after a restart: ${(performance.now() - started).toFixed(0)} ms`);
      assert.deepEqual(reopened, saved);
    }).pipe(
      Effect.provide(Layer.provideMerge(NodeChildProcessSpawner.layer, platform)),
    ) as Effect.Effect<void>,
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
