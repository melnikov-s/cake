import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Context, Effect, Layer, ManagedRuntime, Stream } from "effect";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsPromises, { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import type { ProjectTodoUpdate } from "../../src/contracts/projects/project-todos";
import { IntegrationSessionsLive } from "../../src/layers/IntegrationSessions";
import { unusedListServices } from "../../tests/helpers/unusedAgentServices";
import { invoke } from "../../src/domain/application/agentControl";
import { createMessageBoardOperations } from "../../src/domain/artifacts/cake-message-board-operations";
import * as boards from "../../src/domain/artifacts/messageBoards";
import * as metadata from "../../src/domain/project-sessions/projectSessionMetadata";
import * as agentIds from "../../src/domain/project-sessions/agentIds";
import * as references from "../../src/domain/project-sessions/sessionReferences";
import { createProjectTodoOperations } from "../../src/domain/projects/project-todo-operations";
import * as todoControls from "../../src/domain/projects/projectTodoAssociations";
import { CakeOperationRegistry } from "../../src/services/agent/runtime/cake-operation-registry";
import { CakeSessionRuntimes } from "../../src/services/integrations/CakeSessionRuntimes";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../src/services/integrations/IntegrationRegistry";
import { makeCakeSessionRuntimesLive } from "../../src/services/pi/CakeSessionRuntimes";
import { makePiHistory } from "../../src/services/pi/integration-history";
import { ProjectSessionConfiguration } from "../../src/services/project-sessions/ProjectSessionConfiguration";
import { ApplicationState } from "../../src/services/storage/ApplicationState";
import { makeApplicationStorageLive } from "../../src/services/storage/ApplicationStorage";
import { makeArtifactStorageLive } from "../../src/services/storage/ArtifactStorageLive";
import { makeMessageBoardStorageLive } from "../../src/services/storage/MessageBoardStorageLive";
import { RuntimeRecoveryStorage } from "../../src/services/storage/RuntimeRecoveryStorage";
import { SubagentStorage } from "../../src/services/storage/SubagentStorage";
import { SessionArchiveStorage } from "../../src/services/storage/SessionArchiveStorage";
import { makeSessionArchiveStorageLive } from "../../src/services/storage/SessionArchiveStorageLive";
import { makeSessionBindingStorageLive } from "../../src/services/storage/SessionBindingStorage";
import { makeSessionCardStorageLive } from "../../src/services/storage/SessionCardStorage";
import {
  makeSessionFamilyStorageLive,
  SessionFamilyStorage,
} from "../../src/services/storage/SessionFamilyStorage";
import { workingDirectorySessionPath } from "../../src/services/storage/session-files";
import { ManagedWorktrees } from "../../src/services/worktrees/ManagedWorktrees";

// The counts reported from a slow profile: 2,023 worktree records, 588 active or landed.
// Session counts are an assumption: one per worktree, and half as many again in the project itself.
const WORKTREES = 2_023;
const LIVE_WORKTREES = 588;
const SESSIONS = 3_000;
const samples = Number(process.argv[2] ?? 15);
const onlyCounts = process.argv.includes("--counts");

const root = await mkdtemp(join(tmpdir(), "cake-worktree-scale-"));
const agent = join(root, "agent");
// This child process owns its environment, including Pi's settings and lock paths.
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
const sessionRoot = join(agent, "sessions");
const resolvedRoot = join(root, "resolved");
const metadataRoot = join(root, "session-metadata");
const familyFile = join(root, "families.json");
const timestamp = "2026-01-01T00:00:00.000Z";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
// Hashed, so suffixes are distributed like real UUIDs and almost never collide.
const sessionIdAt = (index: number) => {
  const hex = digest(`session-${index}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const projects = ["main", "other"].map((name) => ({
  path: join(root, name),
  name,
  addedAt: timestamp,
  lastOpenedAt: timestamp,
}));
const project = projects[0]!.path;
const inactiveStates = ["resolved", "discarded", "missing"] as const;
const records = Array.from({ length: WORKTREES }, (_, index) => ({
  projectPath: index % 10 === 9 ? projects[1]!.path : project,
  worktreePath: join(root, "worktrees", `task-${index}`),
  branch: `agent/task-${index}`,
  baseBranch: "main",
  createdAt: timestamp,
  state:
    index < LIVE_WORKTREES
      ? index % 3
        ? ("landed" as const)
        : ("active" as const)
      : inactiveStates[index % 3]!,
}));

const phases = new Map<string, number>();
const counts = new Map<string, number>();
const add = (map: Map<string, number>, key: string, amount: number) =>
  map.set(key, (map.get(key) ?? 0) + amount);
const active = new Map<string, { calls: number; started: number }>();
/** Wall-clock time per phase: overlapping calls count once. */
const begin = (phase: string) => {
  const current = active.get(phase);
  if (current) current.calls++;
  else active.set(phase, { calls: 1, started: performance.now() });
};
const end = (phase: string) => {
  const current = active.get(phase);
  if (!current || --current.calls > 0) return;
  active.delete(phase);
  add(phases, phase, performance.now() - current.started);
};
const timed = <A, E, R>(phase: string, effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    add(counts, phase, 1);
    begin(phase);
    return effect.pipe(Effect.ensuring(Effect.sync(() => end(phase))));
  });
const timedStream = <A, E, R>(phase: string, stream: Stream.Stream<A, E, R>) =>
  Stream.fromEffect(timed(phase, Stream.runCollect(stream))).pipe(
    Stream.flatMap(Stream.fromIterable),
  );
const timeMethod =
  <Args extends unknown[], A, E, R>(
    name: string,
    method: (...args: Args) => Effect.Effect<A, E, R>,
  ) =>
  (...args: Args) =>
    timed(name, method(...args));
const timeStream =
  <Args extends unknown[], A, E, R>(
    name: string,
    method: (...args: Args) => Stream.Stream<A, E, R>,
  ) =>
  (...args: Args) =>
    timedStream(name, method(...args));

async function writeFixture() {
  await mkdir(agent, { recursive: true });
  await writeFile(join(agent, "settings.json"), "{}");
  const resolutions: Record<string, string[]> = {};
  const families: unknown[] = [];
  const bindings = join(root, "session-bindings");
  await mkdir(bindings, { recursive: true });
  for (const { path } of projects) await mkdir(path, { recursive: true });
  const jobs: (() => Promise<void>)[] = [];
  for (let index = 0; index < SESSIONS; index++) {
    const sessionId = sessionIdAt(index);
    const record = records[index];
    const workingDirectory = record?.worktreePath ?? project;
    const projectPath = record?.projectPath ?? project;
    const directory = workingDirectorySessionPath(workingDirectory, sessionRoot);
    const native = index % 2 === 0;
    const resolved = index >= LIVE_WORKTREES && index < SESSIONS - 60;
    if (resolved) (resolutions[directory] ??= []).push(sessionId);
    // Every fifth session leads a family with the next two sessions.
    if (index % 5 === 0 && index + 2 < SESSIONS)
      families.push({
        familyId: `family-${index}`,
        parentSessionId: sessionId,
        projectPath,
        workingDirectory,
        createdAt: timestamp,
        children: [1, 2].map((offset) => ({
          sessionId: sessionIdAt(index + offset),
          parentSessionId: sessionId,
          requestId: `request-${index}-${offset}`,
          workingDirectory: records[index + offset]?.worktreePath ?? project,
          createdAt: timestamp,
        })),
      });
    jobs.push(async () => {
      if (native) {
        await mkdir(directory, { recursive: true });
        const entries = [
          { type: "session", version: 3, id: sessionId, timestamp, cwd: workingDirectory },
          {
            type: "message",
            id: "user",
            parentId: null,
            timestamp,
            message: { role: "user", content: "x".repeat(4_096), timestamp: 1 },
          },
          {
            type: "session_info",
            id: "name",
            parentId: "user",
            timestamp,
            name: `Session ${index}`,
          },
        ];
        const file = join(directory, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`);
        await writeFile(file, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
        await utimes(file, index, index);
      } else
        await writeFile(
          join(bindings, `${digest(sessionId)}.json`),
          JSON.stringify({
            version: 1,
            data: {
              sessionId,
              integration: "fixture",
              nativeRef: `native-${index}`,
              workingDirectory,
              sessionDirectory: sessionRoot,
              createdAt: 1,
              name: `Session ${index}`,
            },
          }),
        );
      if (!resolved) return;
      const hash = digest(sessionId);
      const entries = join(metadataRoot, "projects", digest(projectPath));
      const locators = join(metadataRoot, "sessions", hash.slice(0, 2));
      await mkdir(entries, { recursive: true });
      await mkdir(locators, { recursive: true });
      await writeFile(join(locators, `${hash}.json`), JSON.stringify({ version: 1, projectPath }));
      await writeFile(
        join(entries, `${hash}.json`),
        JSON.stringify({
          version: 2,
          sessionId,
          projectPath,
          projectName: "main",
          workingDirectory,
          activeRoot: sessionRoot,
          resolvedRoot,
          title: `Session ${index}`,
          createdAt: timestamp,
          modifiedAt: timestamp,
        }),
      );
    });
  }
  for (let index = 0; index < jobs.length; index += 64)
    await Promise.all(jobs.slice(index, index + 64).map((job) => job()));
  await mkdir(metadataRoot, { recursive: true });
  await writeFile(
    join(metadataRoot, "resolution.json"),
    JSON.stringify({ version: 1, directories: resolutions }),
  );
  await writeFile(
    familyFile,
    JSON.stringify({ version: 8, data: { families, turns: [], spawnedSessions: [] } }),
  );
}

/** Counts only storage work beneath the fixture. */
function countFilesystem() {
  const tracked = (path: unknown) => typeof path === "string" && path.startsWith(root);
  const patch = (target: Record<string, unknown>, method: string) => {
    const original = target[method];
    if (typeof original !== "function") return;
    target[method] = (path: unknown, ...args: unknown[]) => {
      if (tracked(path)) add(counts, `fs.${method}`, 1);
      return original(path, ...args);
    };
  };
  for (const method of ["readdir", "opendir", "stat", "lstat", "open", "readFile"])
    patch(fsPromises as unknown as Record<string, unknown>, method);
  for (const method of ["statSync", "readdir", "stat", "open", "readFile", "access"])
    patch(fs as unknown as Record<string, unknown>, method);
  syncBuiltinESMExports();
}

const quantile = (values: readonly number[], q: number) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
};
const round = (value: number) => Math.round(value * 10) / 10;

try {
  await writeFixture();
  countFilesystem();
  const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
  const stored = Layer.mergeAll(
    makeSessionBindingStorageLive(root),
    makeSessionCardStorageLive(root),
    makeArtifactStorageLive(join(root, "artifacts")),
    makeMessageBoardStorageLive(join(root, "artifacts")),
    ApplicationState.layer.pipe(
      Layer.provide(makeApplicationStorageLive(join(root, "state"), join(root, "prompts"))),
    ),
    Layer.effect(
      SessionFamilyStorage,
      Effect.map(SessionFamilyStorage, (service) => ({
        ...service,
        state: timeMethod("state", service.state),
        familyForMember: timeMethod("familyForMember", service.familyForMember),
      })),
    ).pipe(Layer.provide(makeSessionFamilyStorageLive(familyFile))),
  ).pipe(Layer.provide(platform));
  const archive = Layer.effect(
    SessionArchiveStorage,
    Effect.map(SessionArchiveStorage, (service) => ({
      ...service,
      resolvedProjects: timeStream("resolvedProjects", service.resolvedProjects),
      resolutionSnapshot: timeMethod("resolutionSnapshot", service.resolutionSnapshot),
      resolvedIds: timeMethod("resolvedIds", service.resolvedIds),
      resolvedIdsAt: timeMethod("resolvedIdsAt", service.resolvedIdsAt),
    })),
  ).pipe(
    Layer.provide(
      makeSessionArchiveStorageLive(metadataRoot, { activeRoot: sessionRoot, resolvedRoot }),
    ),
    Layer.provide(Layer.merge(stored, platform)),
  );
  const recovery = Layer.mock(RuntimeRecoveryStorage, {
    list: () => Effect.succeed([]),
    get: () => Effect.succeed(undefined),
  });
  const native = makeCakeSessionRuntimesLive(() =>
    Promise.reject(new Error("The workload never opens a runtime")),
  ).pipe(Layer.provide(recovery));
  const registry = Layer.effect(
    IntegrationRegistry,
    Effect.map(CakeSessionRuntimes, (service) =>
      makeIntegrationRegistry({
        id: "pi",
        name: "Pi",
        open: () => Promise.reject(new Error("The workload never opens a session")),
        history: makePiHistory(Context.empty(), service, sessionRoot),
      }),
    ),
  ).pipe(Layer.provide(native));
  const runtimes = Layer.effect(
    CakeSessionRuntimes,
    Effect.map(CakeSessionRuntimes, (service) => ({
      ...service,
      sessionIds: timeStream("sessionIds", service.sessionIds),
      sessionIdsAt: timeMethod("sessionIdsAt", service.sessionIdsAt),
      catalog: timeStream("catalog", service.catalog),
      contextMetadata: timeMethod("contextMetadata", service.contextMetadata),
    })),
  ).pipe(
    Layer.provide(IntegrationSessionsLive),
    Layer.provide(Layer.mergeAll(native, registry, stored, recovery)),
  );
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      unusedListServices,
      stored,
      archive,
      runtimes,
      Layer.succeed(ProjectSessionConfiguration, {
        agentDirectory: agent,
        sessionDirectory: sessionRoot,
        resolvedSessionDirectory: resolvedRoot,
      }),
      Layer.mock(ManagedWorktrees, { records: () => Effect.succeed([...records]) }),
      Layer.mock(SubagentStorage, {
        history: {
          list: () => Effect.succeed([]),
          get: () => Effect.succeed(undefined),
          update: () => Effect.void,
          remove: () => Effect.void,
        },
      }),
    ),
  );
  try {
    await runtime.runPromise(
      Effect.gen(function* () {
        const application = yield* ApplicationState;
        yield* application.initialize();
        yield* application.transact((state) =>
          Effect.succeed({ ...defaultApplicationState(), ...state, projects }),
        );
      }),
    );
    // Forty open to-dos, each linked to an unresolved session, as in a busy project.
    const todoIds: string[] = [];
    for (let index = 0; index < 40; index++)
      todoIds.push(
        (
          await runtime.runPromise(
            todoControls.create(project, {
              title: `To-do ${index}`,
              description: "Fixture",
              needsAttention: false,
              associations: [
                { kind: "session", sessionId: sessionIdAt(index * 10), title: "Work" },
              ],
            }),
          )
        ).id,
      );
    const familyParent = sessionIdAt(0);
    await runtime.runPromise(
      Effect.gen(function* () {
        const family = yield* (yield* SessionFamilyStorage).familyForMember(familyParent);
        yield* boards.ensureBoard(family!);
      }),
    );
    const refuse = () => Promise.reject(new Error("Not part of the workload"));
    const operations = new CakeOperationRegistry(
      [
        ...createProjectTodoOperations({
          select: refuse,
          create: refuse,
          updateMany: refuse,
          list: (input) => runtime.runPromise(todoControls.list(project, input)),
          read: (ids) =>
            runtime.runPromise(
              todoControls.read(ids, (found) =>
                Effect.succeed(new Map(found.map((id) => [id, project]))),
              ),
            ),
          update: (input) => runtime.runPromise(todoControls.update(project, input)),
        }),
        ...createMessageBoardOperations({
          deliveryExclusions: refuse,
          append: (input) => runtime.runPromise(boards.append(familyParent, input)),
          readNew: refuse,
          current: refuse,
          read: refuse,
          entryReceipts: refuse,
          sessionReceipts: refuse,
          recordIntake: refuse,
        }),
      ],
      {
        expandIds: (command, input) =>
          timedPromise("expandIds", () => runtime.runPromise(agentIds.expand(command, input))),
      },
    );
    const call = async (command: string, input: object, toolCallId: string) =>
      (
        await operations.invoke(
          { command, input: { ...input } },
          { signal: new AbortController().signal, toolCallId, runtime: {} },
        )
      ).json;
    const revisions = new Map<string, number>(todoIds.map((id) => [id, 0]));
    const caller = {
      kind: "project-session" as const,
      sessionId: "fixture-caller",
      title: "Fixture",
      projectPath: project,
    };
    // Control commands share one signature, which also names what only other commands use.
    const listSessions = Effect.scoped(invoke("sessions.list", { limit: 50 }, caller));
    const cases: Record<string, (sample: number) => Promise<unknown>> = {
      "todos.read": (sample) =>
        call("todos.read", { id: todoIds[sample % todoIds.length] }, `read-${sample}`),
      "todos.update": async (sample) => {
        const id = todoIds[sample % todoIds.length]!;
        const update = {
          id,
          expectedRevision: revisions.get(id)!,
          status: `Working ${sample}`,
          associations: [
            {
              kind: "session",
              sessionId: sessionIdAt((sample % 40) * 10).slice(-8),
              title: "Work",
            },
          ],
        } satisfies ProjectTodoUpdate;
        const receipt = await call("todos.update", update, `update-${sample}`);
        revisions.set(id, (receipt as { revision: number }).revision);
        return { committed: true };
      },
      "todos.list": (sample) =>
        call("todos.list", { view: "reconciliation", limit: 40 }, `list-${sample}`),
      "sessions.list": () => runtime.runPromise(listSessions),
      "boards.append": (sample) =>
        call(
          "boards.append",
          { audience: "workgroup", description: `Finding ${sample}`, body: "Evidence" },
          `append-${sample}`,
        ),
      // Used by session creation. Reported only; see docs/development/agent-verification.md.
      "findLocation (unbound id)": () =>
        runtime.runPromise(metadata.findLocation({ sessionId: sessionIdAt(SESSIONS - 2) })),
    };
    const report: Record<string, unknown>[] = [];
    for (const [name, run] of Object.entries(cases)) {
      const first = performance.now();
      const initial = await run(1_000);
      const firstMs = performance.now() - first;
      assert.ok(initial);
      const times: number[] = [];
      phases.clear();
      counts.clear();
      for (let sample = 0; sample < samples; sample++) {
        const started = performance.now();
        await run(sample);
        times.push(performance.now() - started);
      }
      const mean = (map: Map<string, number>) =>
        Object.fromEntries([...map].map(([key, value]) => [key, round(value / samples)]));
      report.push({
        operation: name,
        ...(onlyCounts
          ? null
          : {
              firstMs: round(firstMs),
              medianMs: round(quantile(times, 0.5)),
              worstMs: round(Math.max(...times)),
              meanPhaseMs: mean(phases),
            }),
        meanCounts: mean(counts),
      });
    }
    // Equal digests on two revisions mean equal answers, not only equal speed.
    // Paths, the chat IDs made from them, and file times differ between runs.
    const roster = (await runtime.runPromise(references.catalog()))
      .map((entry) => entry.sessionId)
      .filter((id) => !id.startsWith("project-chat:"))
      .sort();
    const listing = await cases["sessions.list"]!(0);
    const answers = {
      roster: roster.length,
      rosterDigest: digest(JSON.stringify(roster)).slice(0, 16),
      sessionsListDigest: digest(
        JSON.stringify(listing, (key, value: unknown) =>
          key === "sampledAt" ? 0 : value,
        ).replaceAll(root, ""),
      ).slice(0, 16),
    };
    console.log(
      JSON.stringify(
        {
          worktrees: WORKTREES,
          live: LIVE_WORKTREES,
          sessions: SESSIONS,
          samples,
          answers,
          report,
        },
        null,
        2,
      ),
    );
  } finally {
    await runtime.dispose();
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

async function timedPromise<A>(phase: string, run: () => Promise<A>) {
  begin(phase);
  try {
    return await run();
  } finally {
    end(phase);
  }
}
