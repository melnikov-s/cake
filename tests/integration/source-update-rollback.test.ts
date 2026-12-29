import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { Effect, Layer } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { installedUpdate, superviseCake, type CakeLaunch } from "../../scripts/source-launcher.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { BootstrapLive } from "../../src/main/BootstrapLive";
import {
  ApplicationStorage,
  makeApplicationStorageLive,
} from "../../src/services/storage/ApplicationStorage";

const exec = promisify(execFile);
const text = "Checked the change and recorded what remains open. ".repeat(20).trim();

/** The build from before documents had journals. It reads whole files up to its own versions, and
 * needs the archive generation which application.json names. */
const previousBuild = `
import { appendFileSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
const launch = JSON.parse(process.env.CAKE_SOURCE_LAUNCH);
const state = join(process.env.CAKE_HOME, "state");
const read = (name, version) => {
  const document = JSON.parse(readFileSync(join(state, name), "utf8"));
  if (document.version > version) throw new Error(name + " has version " + document.version);
  return document.data;
};
const { todos } = read("application.json", 12).projects[0];
const turns = read("session-families.json", 13).turns.map(({ turnId }) => turnId);
const drawn = read("artifacts/catalog.json", 5).states[0].value;
const archive = new DatabaseSync(join(state, "todo-archive.sqlite"), { readOnly: true });
const saved = archive.prepare("SELECT total FROM revisions WHERE revision = ?").get(todos.archiveRevision);
archive.close();
appendFileSync(join(process.env.CAKE_HOME, "results.jsonl"), JSON.stringify({
  mode: "previous", turns: turns.slice(200), open: todos.items.length, done: saved.total, drawn,
  failure: launch.failure?.message,
}) + "\\n");
if (!launch.failure && !process.env.NEXT) process.send({ type: "cake:restart", directory: process.env.UPDATE, handoff: {} });
process.disconnect();
`;

type Mode =
  | "exit"
  | "kill"
  | "accept"
  | "lost"
  | "old launcher"
  /** An earlier launcher that never got the message and returns to the previous build. */
  | "unanswered"
  | "not installed";

/** Updates from the previous build with the real launcher, and real processes on one CAKE_HOME.
 * Then starts Cake again, with the build that `pnpm start` chooses. */
async function update(mode: Mode) {
  const root = await mkdtemp(join(process.cwd(), ".source-update-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const state = join(root, "state");
  const project = join(root, "project");
  await mkdir(state);
  await mkdir(project);
  // The checkout has the previous build in `out/`, and one commit more, which was built.
  const checkout = join(root, "checkout");
  const builds = join(root, "source-builds");
  const updated = join(builds, "update");
  // The previous build was an update too, so only `source-builds` has it.
  const previous = join(builds, "previous");
  const output = join(checkout, "out");
  await mkdir(join(output, "main"), { recursive: true });
  await mkdir(join(updated, "out", "main"), { recursive: true });
  await mkdir(join(previous, "out", "main"), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Cake", "-c", "user.email=cake@test", ...args], {
      cwd: checkout,
      encoding: "utf8",
    }).trim();
  git("init", "-q");
  for (const directory of [output, join(updated, "out")]) {
    git("commit", "-q", "--allow-empty", "-m", "Build");
    await writeFile(
      join(directory, "main", "source-build.json"),
      JSON.stringify({ commit: git("rev-parse", "HEAD"), mode: "slim" }),
    );
  }
  // `.js` is a module only where a package says so.
  await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(join(output, "main", "main.js"), previousBuild);
  await writeFile(join(previous, "out", "main", "main.js"), previousBuild);
  // Nothing can replace a directory with a file.
  if (mode === "not installed") await mkdir(join(builds, "installed.json"));
  await exec(process.execPath, [
    "--input-type=module",
    "--eval",
    `import { build } from "esbuild"; import { serverBuildOptions } from "./scripts/build-server.mjs"; await build({ ...serverBuildOptions, entryPoints: ["tests/integration/fixtures/source-update-build.ts"], outfile: ${JSON.stringify(join(updated, "out", "main", "main.js"))} });`,
  ]);
  await writeFile(
    join(state, "session-families.json"),
    JSON.stringify({
      version: 13,
      data: {
        families: [],
        spawnedSessions: [],
        turns: Array.from({ length: 200 }, (_, index) => ({
          sessionId: `session-${index}`,
          senderSessionId: "root",
          turnId: `saved-${index}`,
          requestMessageId: `request-${index}`,
          threadId: `thread-${index}`,
          reported: true,
          outcome: "complete",
          resultDelivery: "notification",
          report: { outcome: "result", text },
        })),
      },
    }),
  );
  const addedAt = "2026-01-01T00:00:00.000Z";
  const digest = "a".repeat(64);
  await mkdir(join(state, "artifacts", "blobs"), { recursive: true });
  await writeFile(join(state, "artifacts", "blobs", `${digest}.json`), "{}");
  await writeFile(
    join(state, "artifacts", "catalog.json"),
    JSON.stringify({
      version: 5,
      data: {
        lineages: [
          {
            id: "drawing",
            global: true,
            createdAt: addedAt,
            latestRevision: 1,
            revisions: [
              {
                revision: 1,
                digest,
                kind: "widget",
                publishedAt: addedAt,
                publishedBySessionId: "root",
                workingDirectory: project,
              },
            ],
          },
        ],
        links: [],
        states: [{ lineageId: "drawing", version: 7, value: "before" }],
      },
    }),
  );
  await writeFile(
    join(state, "application.json"),
    JSON.stringify({
      version: 11,
      data: {
        ...defaultApplicationState(),
        projects: [
          {
            path: project,
            name: "Project",
            addedAt,
            lastOpenedAt: addedAt,
            todos: {
              ...emptyProjectTodos(),
              items: Array.from({ length: 60 }, (_, index) => ({
                id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
                title: `Task ${index}`,
                description: text,
                status: "",
                revision: 1,
                state: index < 5 ? "done" : "open",
                associations: [],
              })),
            },
          },
        ],
      },
    }),
  );
  // Version 12 with its archive, as the previous build keeps it.
  await Effect.runPromise(
    Effect.flatMap(ApplicationStorage, (storage) => storage.load()).pipe(
      Effect.provide(
        makeApplicationStorageLive(state, join(root, "prompts"), {
          mayStartJournal: () => false,
        }).pipe(Layer.provideMerge(BootstrapLive)),
      ),
    ),
  );

  const start = async (first: string, next = false) => {
    const launches: { directory: string; launch: CakeLaunch }[] = [];
    const cake = superviseCake({
      directory: first,
      spawn: (directory, given) => {
        const { acknowledges, ...rest } = given;
        const launch = (mode === "old launcher" || mode === "unanswered") && !next ? rest : given;
        launches.push({ directory, launch });
        const child = spawn(process.execPath, [join(directory, "out", "main", "main.js")], {
          stdio: ["ignore", "ignore", "pipe", "ipc"],
          env: {
            PATH: process.env.PATH,
            HOME: root,
            CAKE_HOME: root,
            PI_CODING_AGENT_DIR: join(root, "pi"),
            PROJECT: project,
            UPDATE: updated,
            MODE: next ? "next" : mode,
            ...(next ? { NEXT: "1" } : null),
            CAKE_SOURCE_LAUNCH: JSON.stringify({ ...launch, root: checkout, builds, directory }),
          },
        });
        if ((mode !== "lost" && mode !== "unanswered") || next) return child;
        const { emit } = child;
        child.emit = (event: string | symbol, ...args: unknown[]) =>
          event === "message" && isDeepStrictEqual(args[0], { type: "cake:started" })
            ? true
            : emit.call(child, event, ...args);
        return child;
      },
    });
    expect(await cake.done).toBe(0);
    return launches.map(({ directory }) => (directory === updated ? "update" : "previous"));
  };
  const saved = async () => ({
    versions: await Promise.all(
      ["application.json", "session-families.json", "artifacts/catalog.json"].map(
        async (name) => JSON.parse(await readFile(join(state, name), "utf8")).version,
      ),
    ),
    journals: (await readdir(state)).filter((file) => file.endsWith(".journal")).length,
    builds: (await readdir(builds)).filter((name) => name !== "installed.json").sort(),
  });

  const started = await start(previous);
  const afterUpdate = await saved();
  const chosen = await installedUpdate({ root: checkout, output, builds });
  const [next] = await start(chosen ?? checkout, true);
  return {
    started,
    afterUpdate,
    next,
    afterNext: await saved(),
    results: (await readFile(join(root, "results.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  };
}

const turns = (...names: string[]) =>
  names.flatMap((name) => [0, 1, 2].map((index) => `${name}-${index}`));
/** The previous build can still run. */
const whole = { versions: [12, 13, 5], journals: 0, builds: ["previous", "update"] };
const journaled = { versions: [13, 14, 6], journals: 2, builds: ["update"] };

it.each([
  ["exit", ["trial"], "previous"],
  ["kill", ["trial"], "previous"],
  // The build worked, and the launcher never learned about it.
  ["lost", ["trial", "waiting"], "previous"],
  // It could not know that, and already named itself for the next start.
  ["unanswered", ["trial", "waiting"], "update"],
] as const)(
  "returns to a build without journals after a trial that saved records and to-dos (%s)",
  async (mode, names, chosen) => {
    const { started, results, afterUpdate, next } = await update(mode);
    expect(started).toEqual(["previous", "update", "previous"]);
    expect(results[0]).toEqual({ mode: "previous", turns: [], open: 55, done: 5, drawn: "before" });
    expect(results.filter((result) => result.mode === "previous").at(1)).toEqual({
      mode: "previous",
      turns: turns(...names),
      open: 55 - names.length * 3,
      done: 5 + names.length * 3,
      drawn: names.at(-1),
      failure: "The new version stopped while it was starting.",
    });
    expect(afterUpdate).toEqual(whole);
    expect(next).toBe(chosen);
  },
  60_000,
);

it("starts journals once the update is accepted and the next start uses it", async () => {
  const { started, afterUpdate, next, afterNext, results } = await update("accept");
  expect(started).toEqual(["previous", "update"]);
  expect(afterUpdate).toEqual(journaled);
  expect(next).toBe("update");
  expect(afterNext).toEqual(journaled);
  expect(results.at(-1)).toEqual({
    mode: "next",
    turns: turns("trial", "settled", "next-settled"),
    open: 46,
    drawn: "settled",
  });
}, 60_000);

it("waits for the next start when the launcher does not answer", async () => {
  const { started, afterUpdate, next, afterNext } = await update("old launcher");
  expect(started).toEqual(["previous", "update"]);
  expect(afterUpdate).toEqual(whole);
  expect(next).toBe("update");
  expect(afterNext).toEqual(journaled);
}, 60_000);

it("starts no journals when the next start would use the previous build", async () => {
  const { started, afterUpdate, next, results } = await update("not installed");
  expect(started).toEqual(["previous", "update"]);
  expect(afterUpdate).toEqual(whole);
  expect(next).toBe("previous");
  expect(results.at(-1)).toEqual({
    mode: "previous",
    turns: turns("trial", "settled"),
    open: 49,
    done: 11,
    drawn: "settled",
  });
}, 60_000);
