import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Effect, Layer, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveCakePaths, type CakePaths } from "../../../../src/config/CakePaths";
import { defaultApplicationState } from "../../../../src/contracts/application/application-data";
import {
  applyPendingProjectRepoint,
  readProjectRepointFailure,
  readProjectRepointJournal,
  requestProjectRepoint,
} from "../../../../src/services/projects/project-repoint-migration";
import { piProjectSessionDirectory } from "../../../../src/services/pi/PiPaths";
import {
  ApplicationStorage,
  makeApplicationStorageLive,
} from "../../../../src/services/storage/ApplicationStorage";
import { SessionArchiveStorage } from "../../../../src/services/storage/SessionArchiveStorage";
import { makeSessionArchiveStorageLive } from "../../../../src/services/storage/SessionArchiveStorageLive";

const PlatformLive = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const chatId = (path: string) => `project-chat:${sha(path)}`;
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const timestamp = "2026-01-01T00:00:00.000Z";

async function write(path: string, content: string | Uint8Array) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}
const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const header = async (path: string) =>
  JSON.parse((await readFile(path, "utf8")).split("\n")[0] ?? "{}");

const transcript = (id: string, cwd: string, extra: Record<string, unknown> = {}) =>
  `${[
    { type: "session", version: 3, id, timestamp, cwd, ...extra },
    {
      type: "message",
      id: `${id}-user`,
      parentId: null,
      timestamp,
      message: { role: "user", content: `Work in ${cwd}`, timestamp: 1 },
    },
  ]
    .map((entry) => JSON.stringify(entry))
    .join("\n")}\n`;

async function snapshot(root: string) {
  const files = new Map<string, string>();
  const directories: string[] = [];
  const walk = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const key = relative(root, path);
      if (entry.isDirectory()) {
        directories.push(key);
        await walk(path);
      } else if (!key.endsWith("project-repoint.failed.json"))
        files.set(key, sha((await readFile(path)).toString("base64")));
    }
  };
  await walk(root);
  return { files: Object.fromEntries([...files].sort()), directories: directories.sort() };
}

const runArchive = <A, E>(
  paths: CakePaths,
  use: (storage: SessionArchiveStorage["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.flatMap(SessionArchiveStorage, use).pipe(
      Effect.provide(
        makeSessionArchiveStorageLive(paths.resolvedProjectMetadata, {
          activeRoot: paths.piSessions,
          resolvedRoot: paths.piResolvedSessions,
        }).pipe(Layer.provide(PlatformLive)),
      ),
    ),
  );

const runApplication = <A, E>(
  paths: CakePaths,
  use: (storage: ApplicationStorage["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.flatMap(ApplicationStorage, use).pipe(
      Effect.provide(
        makeApplicationStorageLive(paths.state, paths.prompts).pipe(Layer.provide(PlatformLive)),
      ),
    ),
  );

interface Fixture {
  readonly root: string;
  readonly home: string;
  readonly paths: CakePaths;
  readonly oldPath: string;
  readonly newPath: string;
  readonly sibling: string;
  readonly worktree: string;
  readonly handleId: string;
  readonly todoId: string;
  readonly globalTodoId: string;
  readonly rootSessionFile: string;
  readonly worktreeSessionFile: string;
}

/** A temp HOME with Project state in every store `projects.repoint` must carry along. */
async function makeFixture(): Promise<Fixture> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cake-project-move-")));
  const home = join(root, "home");
  const agent = join(home, ".pi", "agent");
  vi.stubEnv("HOME", home);
  vi.stubEnv("CAKE_HOME", join(home, ".cake"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agent);
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "");
  const paths = resolveCakePaths({ homeDirectory: home, piAgentDirectory: agent });
  const oldPath = join(root, "trees", "feature", "src", "app");
  const newPath = join(root, "trees", "root", "src", "app");
  const sibling = `${oldPath}-tools`;
  const worktree = join(root, "trees", "feature", ".src-worktrees", "fix-login");
  for (const directory of [oldPath, newPath, sibling, worktree])
    await mkdir(directory, { recursive: true });
  const oldChat = chatId(oldPath);
  const handleId = randomUUID();
  const todoId = randomUUID();
  const globalTodoId = randomUUID();

  // Registry, settings, Project to-dos and the global list's associations.
  const todo = (id: string, associations: unknown[]) => ({
    items: [
      {
        id,
        title: "Ship login fix",
        description: "",
        status: "",
        state: "open",
        revision: 0,
        associations,
      },
    ],
    selectedId: id,
    sequence: 0,
    deliveryToken: null,
    pending: [],
  });
  await runApplication(paths, (storage) =>
    storage.save({
      ...defaultApplicationState(),
      projects: [
        {
          path: oldPath,
          name: "App",
          addedAt: timestamp,
          lastOpenedAt: timestamp,
          settings: {
            worktreeCreateCommand: "dev tree create {branchName}",
            worktreeSetupCommands: "",
            worktreeRemoveCommand: "",
            worktreeCommandTimeoutSeconds: 0,
            worktreeLanding: "pull-request",
            worktreeSetupInstructions: "",
            customInstructions: "",
            projectChatInstructions: "Keep the chat brief.",
          },
          todos: todo(todoId, [
            { kind: "session", sessionId: "root-active", title: "Root work" },
            { kind: "subagent", parentSessionId: oldChat, handleId, title: "Worker" },
          ]),
        },
        { path: sibling, name: "Tools", addedAt: timestamp, lastOpenedAt: timestamp },
      ],
      cakeChatTodos: todo(globalTodoId, [
        { kind: "session", sessionId: oldChat, title: "App Project Chat" },
      ]),
    } as never),
  );

  // Managed worktree outside the Project folder.
  await write(
    paths.worktrees,
    json({
      schemaVersion: 1,
      records: [
        {
          projectPath: oldPath,
          worktreePath: worktree,
          branch: "fix-login",
          baseBranch: "main",
          createdAt: timestamp,
        },
      ],
    }),
  );

  // Pi transcripts: active and resolved root-cwd sessions, a managed-worktree session forked from
  // the root session, and a private worker transcript.
  const rootDirectory = piProjectSessionDirectory(oldPath, paths.piSessions).directory;
  const rootSessionFile = join(rootDirectory, "2026-01-01T00-00-00-000Z_root-active.jsonl");
  await write(rootSessionFile, transcript("root-active", oldPath));
  await write(
    join(rootDirectory, "2026-01-01T00-00-01-000Z_root-resolved.jsonl"),
    transcript("root-resolved", oldPath),
  );
  const worktreeDirectory = piProjectSessionDirectory(worktree, paths.piSessions).directory;
  const worktreeSessionFile = join(worktreeDirectory, "2026-01-01T00-00-02-000Z_wt-active.jsonl");
  await write(
    worktreeSessionFile,
    transcript("wt-active", worktree, { parentSession: rootSessionFile }),
  );
  await write(
    join(worktreeDirectory, "2026-01-01T00-00-03-000Z_wt-resolved.jsonl"),
    transcript("wt-resolved", worktree),
  );
  await write(
    join(
      piProjectSessionDirectory(oldPath, paths.piSubagentSessions).directory,
      "2026-01-01T00-00-04-000Z_worker.jsonl",
    ),
    transcript("worker", oldPath),
  );
  // Another Project's transcripts stay where they are.
  await write(
    join(
      piProjectSessionDirectory(sibling, paths.piSessions).directory,
      "2026-01-01T00-00-05-000Z_tools.jsonl",
    ),
    transcript("tools", sibling),
  );

  // Resolved Project Sessions (root and managed worktree) in Cake's archive metadata.
  await runArchive(paths, (archive) =>
    Effect.gen(function* () {
      const location = (cwd: string) => ({
        cwd,
        activeRoot: paths.piSessions,
        resolvedRoot: paths.piResolvedSessions,
      });
      yield* archive.resolveProject("root-resolved", location(oldPath), {
        projectPath: oldPath,
        projectName: "App",
      });
      yield* archive.resolveProject("wt-resolved", location(worktree), {
        projectPath: oldPath,
        projectName: "App",
        worktreeName: "fix-login",
      });
      yield* archive.migrateProject(oldPath, "App", []).pipe(Stream.runDrain);
    }),
  );

  // Project Chat history.
  await write(
    join(paths.home, "pi", "project-chats", sha(oldPath), "coordinator.sqlite"),
    "project chat history",
  );

  // Secondary stores.
  await write(
    join(paths.state, "automations.json"),
    json({ version: 1, data: { automations: [{ id: "a1", projectPath: oldPath }] } }),
  );
  await write(
    paths.sessionFamilies,
    json({
      families: [
        {
          rootSessionId: oldChat,
          members: [{ sessionId: "root-active", workingDirectory: oldPath }],
        },
      ],
    }),
  );
  await write(
    join(paths.state, "session-coordination.json"),
    json({ deliveries: [{ from: oldChat, to: "root-active", cwd: oldPath }] }),
  );
  const taskInput = join(paths.state, "task-inputs", encodeURIComponent(oldChat), "input-1");
  await write(join(taskInput, "grant.json"), json({ ownerSessionId: oldChat }));
  await write(join(taskInput, "input.txt"), `Input mentioning ${oldPath}`);
  await write(
    join(paths.artifacts, "catalog.json"),
    json({
      data: {
        lineages: {},
        links: [{ lineageId: "l1", target: { type: "session", sessionId: oldChat } }],
        states: {},
      },
    }),
  );
  await write(join(paths.artifacts, "blobs", "ab", "blob"), `Artifact about ${oldPath}`);
  await write(
    join(paths.state, "private-workers", "worker.json"),
    json({ handleId, parentSessionId: oldChat, projectPath: oldPath, workingDirectory: worktree }),
  );
  await write(
    join(paths.state, "private-worker-history", "history.json"),
    json({ parentSessionId: oldChat, workingDirectory: oldPath }),
  );
  await write(
    join(paths.state, "recovery-intents", `${sha(oldChat)}.json`),
    json({ sessionId: oldChat, workingDirectory: oldPath }),
  );
  await write(
    join(paths.reviews, sha(oldPath), `${sha("root-active")}.json`),
    json({ workspacePath: oldPath, sessionId: "root-active" }),
  );
  await write(
    join(paths.state, "project-canvases", `${encodeURIComponent(oldChat)}.json`),
    json({ sessionId: oldChat, blocks: [] }),
  );
  await write(
    join(paths.state, "unrelated.json"),
    json({ note: `prose mentioning ${oldPath} stays`, sibling }),
  );
  const activity = new DatabaseSync(join(paths.state, "activity.sqlite"));
  activity.exec(
    "CREATE TABLE activity (id TEXT PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, project_path TEXT, entry TEXT NOT NULL)",
  );
  activity
    .prepare("INSERT INTO activity VALUES (?, ?, ?, ?, ?)")
    .run("e1", timestamp, "session", oldPath, JSON.stringify({ sessionId: oldChat }));
  activity
    .prepare("INSERT INTO activity VALUES (?, ?, ?, ?, ?)")
    .run("e2", timestamp, "session", sibling, JSON.stringify({ sessionId: "tools" }));
  activity.close();

  return {
    root,
    home,
    paths,
    oldPath,
    newPath,
    sibling,
    worktree,
    handleId,
    todoId,
    globalTodoId,
    rootSessionFile,
    worktreeSessionFile,
  };
}

let fixture: Fixture | undefined;
beforeEach(() => {
  fixture = undefined;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  if (fixture) await rm(fixture.root, { recursive: true, force: true });
});

describe("project repoint migration", () => {
  it("moves every Project-keyed record to the new folder", async () => {
    const f = (fixture = await makeFixture());
    const { paths, oldPath, newPath } = f;
    const oldChat = chatId(oldPath);
    const newChat = chatId(newPath);
    await requestProjectRepoint(paths, { oldPath, newPath });

    expect(await applyPendingProjectRepoint(paths)).toEqual({
      status: "applied",
      oldPath,
      newPath,
    });
    expect(await readProjectRepointJournal(paths)).toBeUndefined();

    // Registry, settings, Project to-dos and global to-do associations (decoded by the real store).
    const application = await runApplication(paths, (storage) => storage.load());
    const project = application.state.projects.find((item) => item.name === "App");
    expect(project?.path).toBe(newPath);
    expect(project?.settings?.worktreeLanding).toBe("pull-request");
    expect(project?.settings?.projectChatInstructions).toBe("Keep the chat brief.");
    expect(project?.todos?.items[0]?.id).toBe(f.todoId);
    expect(project?.todos?.items[0]?.associations).toEqual([
      { kind: "session", sessionId: "root-active", title: "Root work" },
      { kind: "subagent", parentSessionId: newChat, handleId: f.handleId, title: "Worker" },
    ]);
    expect(application.state.cakeChatTodos?.items[0]?.associations).toEqual([
      { kind: "session", sessionId: newChat, title: "App Project Chat" },
    ]);
    expect(application.state.projects.find((item) => item.name === "Tools")?.path).toBe(f.sibling);

    // Project Chat history moved with its new identity.
    expect(
      await readFile(
        join(paths.home, "pi", "project-chats", sha(newPath), "coordinator.sqlite"),
        "utf8",
      ),
    ).toBe("project chat history");
    await expect(readdir(join(paths.home, "pi", "project-chats"))).resolves.toEqual([sha(newPath)]);

    // Root-cwd sessions resolve under the new path through Pi's own listing.
    const newDirectory = piProjectSessionDirectory(newPath, paths.piSessions).directory;
    const listed = await SessionManager.list(newPath, newDirectory);
    expect(listed.map((session) => session.id).sort()).toEqual(["root-active", "root-resolved"]);
    await expect(
      readdir(piProjectSessionDirectory(oldPath, paths.piSessions).directory),
    ).rejects.toThrow();
    // Managed-worktree sessions keep their directory and point at the moved parent.
    expect(await header(f.worktreeSessionFile)).toMatchObject({
      cwd: f.worktree,
      parentSession: join(newDirectory, "2026-01-01T00-00-00-000Z_root-active.jsonl"),
    });
    expect(
      await header(
        join(
          piProjectSessionDirectory(newPath, paths.piSubagentSessions).directory,
          "2026-01-01T00-00-04-000Z_worker.jsonl",
        ),
      ),
    ).toMatchObject({ cwd: newPath });
    expect(
      await SessionManager.list(
        f.sibling,
        piProjectSessionDirectory(f.sibling, paths.piSessions).directory,
      ),
    ).toHaveLength(1);

    // Resolved root and worktree Project Sessions belong to the new path.
    const archived = await runArchive(paths, (archive) =>
      Effect.gen(function* () {
        return {
          moved: yield* archive.resolvedProjects(newPath).pipe(Stream.runCollect),
          old: yield* archive.resolvedProjects(oldPath).pipe(Stream.runCollect),
          migrated: yield* archive.projectMigrationComplete(newPath),
          rootLocation: yield* archive.locate("root-resolved", {
            cwd: newPath,
            activeRoot: paths.piSessions,
            resolvedRoot: paths.piResolvedSessions,
          }),
          activeLocation: yield* archive.locate("root-active", {
            cwd: newPath,
            activeRoot: paths.piSessions,
            resolvedRoot: paths.piResolvedSessions,
          }),
        };
      }),
    );
    expect(
      [...archived.moved]
        .map((entry) => [entry.sessionId, entry.projectPath, entry.workingDirectory])
        .sort(),
    ).toEqual([
      ["root-resolved", newPath, newPath],
      ["wt-resolved", newPath, f.worktree],
    ]);
    expect([...archived.old]).toEqual([]);
    expect(archived.migrated).toBe(true);
    expect(archived.rootLocation).toBe("resolved");
    expect(archived.activeLocation).toBe("active");

    // Managed worktree association.
    expect((await readJson(paths.worktrees)).records[0]).toMatchObject({
      projectPath: newPath,
      worktreePath: f.worktree,
    });

    // Secondary stores.
    expect((await readJson(join(paths.state, "automations.json"))).data.automations[0]).toEqual({
      id: "a1",
      projectPath: newPath,
    });
    expect((await readJson(paths.sessionFamilies)).families[0]).toEqual({
      rootSessionId: newChat,
      members: [{ sessionId: "root-active", workingDirectory: newPath }],
    });
    expect(await readJson(join(paths.state, "session-coordination.json"))).toEqual({
      deliveries: [{ from: newChat, to: "root-active", cwd: newPath }],
    });
    const taskInput = join(paths.state, "task-inputs", encodeURIComponent(newChat), "input-1");
    expect(await readJson(join(taskInput, "grant.json"))).toEqual({ ownerSessionId: newChat });
    expect(await readFile(join(taskInput, "input.txt"), "utf8")).toBe(
      `Input mentioning ${oldPath}`,
    );
    expect((await readJson(join(paths.artifacts, "catalog.json"))).data.links).toEqual([
      { lineageId: "l1", target: { type: "session", sessionId: newChat } },
    ]);
    expect(await readFile(join(paths.artifacts, "blobs", "ab", "blob"), "utf8")).toBe(
      `Artifact about ${oldPath}`,
    );
    expect(await readJson(join(paths.state, "private-workers", "worker.json"))).toEqual({
      handleId: f.handleId,
      parentSessionId: newChat,
      projectPath: newPath,
      workingDirectory: f.worktree,
    });
    expect(await readJson(join(paths.state, "private-worker-history", "history.json"))).toEqual({
      parentSessionId: newChat,
      workingDirectory: newPath,
    });
    expect(await readdir(join(paths.state, "recovery-intents"))).toEqual([`${sha(newChat)}.json`]);
    expect(await readJson(join(paths.state, "recovery-intents", `${sha(newChat)}.json`))).toEqual({
      sessionId: newChat,
      workingDirectory: newPath,
    });
    expect(await readdir(paths.reviews)).toEqual([sha(newPath)]);
    expect(await readJson(join(paths.reviews, sha(newPath), `${sha("root-active")}.json`))).toEqual(
      { workspacePath: newPath, sessionId: "root-active" },
    );
    expect(await readdir(join(paths.state, "project-canvases"))).toEqual([
      `${encodeURIComponent(newChat)}.json`,
    ]);
    expect(await readJson(join(paths.state, "unrelated.json"))).toEqual({
      note: `prose mentioning ${oldPath} stays`,
      sibling: f.sibling,
    });
    const activity = new DatabaseSync(join(paths.state, "activity.sqlite"));
    expect(
      activity.prepare("SELECT id, project_path, entry FROM activity ORDER BY id").all(),
    ).toEqual([
      { id: "e1", project_path: newPath, entry: JSON.stringify({ sessionId: newChat }) },
      { id: "e2", project_path: f.sibling, entry: JSON.stringify({ sessionId: "tools" }) },
    ]);
    activity.close();

    // Nothing Cake owns still names the old Project identity.
    const leftovers: string[] = [];
    const scan = async (directory: string) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (path.includes(sha(oldPath)) || path.includes(encodeURIComponent(oldChat)))
          leftovers.push(path);
        if (entry.isDirectory()) await scan(path);
        else if (
          entry.name.endsWith(".json") &&
          (await readFile(path, "utf8")).includes(sha(oldPath))
        )
          leftovers.push(path);
      }
    };
    await scan(f.home);
    expect(leftovers).toEqual([]);
    expect(
      Object.keys((await snapshot(f.home)).files).filter((key) => key.includes("cake-repoint")),
    ).toEqual([]);
  });

  it("rolls everything back when a step fails mid-migration", async () => {
    const f = (fixture = await makeFixture());
    const before = await snapshot(f.home);
    await requestProjectRepoint(f.paths, { oldPath: f.oldPath, newPath: f.newPath });
    let applied = 0;

    const outcome = await applyPendingProjectRepoint(f.paths, {
      beforeStep: ({ phase }) => {
        if (phase === "apply" && ++applied === 12) throw new Error("disk full");
      },
    });

    expect(outcome).toEqual({
      status: "rolled-back",
      oldPath: f.oldPath,
      newPath: f.newPath,
      message: "disk full",
    });
    expect(applied).toBe(12);
    expect(await snapshot(f.home)).toEqual(before);
    expect(await readProjectRepointFailure(f.paths)).toMatchObject({ message: "disk full" });
  });

  it("restores the previous folder on the next start after a crash mid-migration", async () => {
    const f = (fixture = await makeFixture());
    const before = await snapshot(f.home);
    await requestProjectRepoint(f.paths, { oldPath: f.oldPath, newPath: f.newPath });
    const crashed = join(f.root, "crashed-home");
    let applied = 0;

    // Freeze the exact on-disk state partway through the swap, as a crash would leave it.
    await applyPendingProjectRepoint(f.paths, {
      beforeStep: async ({ phase }) => {
        if (phase === "apply" && ++applied === 9) {
          await cp(f.home, crashed, { recursive: true });
          throw new Error("crash");
        }
      },
    });
    await rm(f.home, { recursive: true });
    await cp(crashed, f.home, { recursive: true });
    expect((await readProjectRepointJournal(f.paths))?.phase).toBe("applying");

    const outcome = await applyPendingProjectRepoint(f.paths);

    expect(outcome.status).toBe("rolled-back");
    expect(await snapshot(f.home)).toEqual(before);
  });

  it("refuses to overwrite state that already exists at the new folder", async () => {
    const f = (fixture = await makeFixture());
    const existing = join(
      f.paths.home,
      "pi",
      "project-chats",
      sha(f.newPath),
      "coordinator.sqlite",
    );
    await write(existing, "another chat");
    const before = await snapshot(f.home);
    await requestProjectRepoint(f.paths, { oldPath: f.oldPath, newPath: f.newPath });

    const outcome = await applyPendingProjectRepoint(f.paths);

    expect(outcome).toMatchObject({ status: "failed" });
    expect(outcome.status !== "none" && outcome.message).toContain("already has state");
    expect(await snapshot(f.home)).toEqual(before);
  });

  it("does not apply a request whose new folder became registered", async () => {
    const f = (fixture = await makeFixture());
    const before = await snapshot(f.home);
    await requestProjectRepoint(f.paths, { oldPath: f.oldPath, newPath: f.sibling });

    const outcome = await applyPendingProjectRepoint(f.paths);

    expect(outcome).toMatchObject({ status: "failed" });
    expect(await snapshot(f.home)).toEqual(before);
    expect(await readProjectRepointJournal(f.paths)).toBeUndefined();
  });

  it("allows only one pending folder change", async () => {
    const f = (fixture = await makeFixture());
    await requestProjectRepoint(f.paths, { oldPath: f.oldPath, newPath: f.newPath });
    await expect(
      requestProjectRepoint(f.paths, { oldPath: f.sibling, newPath: f.newPath }),
    ).rejects.toThrow(/already waiting/);
  });
});
