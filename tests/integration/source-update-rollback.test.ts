import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { superviseCake, type CakeLaunch } from "../../scripts/source-launcher.mjs";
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
const archive = new DatabaseSync(join(state, "todo-archive.sqlite"), { readOnly: true });
const saved = archive.prepare("SELECT total FROM revisions WHERE revision = ?").get(todos.archiveRevision);
archive.close();
appendFileSync(join(process.env.CAKE_HOME, "results.jsonl"), JSON.stringify({
  mode: "previous", turns: turns.slice(200), open: todos.items.length, done: saved.total,
  failure: launch.failure?.message,
}) + "\\n");
if (!launch.failure) process.send({ type: "cake:restart", directory: "/update", handoff: {} });
process.disconnect();
`;

/** Updates from the previous build with the real launcher, and real processes on one CAKE_HOME. */
async function update(mode: "exit" | "kill" | "accept") {
  const root = await mkdtemp(join(process.cwd(), ".source-update-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const state = join(root, "state");
  const project = join(root, "project");
  await mkdir(state);
  await mkdir(project);
  await writeFile(
    join(root, "source-build.json"),
    JSON.stringify({ commit: "update", mode: "slim" }),
  );
  await writeFile(join(root, "previous.mjs"), previousBuild);
  await exec(process.execPath, [
    "--input-type=module",
    "--eval",
    `import { build } from "esbuild"; import { serverBuildOptions } from "./scripts/build-server.mjs"; await build({ ...serverBuildOptions, entryPoints: ["tests/integration/fixtures/source-update-build.ts"], outfile: ${JSON.stringify(join(root, "update.mjs"))} });`,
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
        makeApplicationStorageLive(state, join(root, "prompts"), { mayStartJournal: () => false }),
      ),
      Effect.provide(BootstrapLive),
    ),
  );

  const launches: { directory: string; launch: CakeLaunch }[] = [];
  const cake = superviseCake({
    directory: "/previous",
    spawn: (directory, launch) => {
      launches.push({ directory, launch });
      return spawn(
        process.execPath,
        [join(root, directory === "/update" ? "update.mjs" : "previous.mjs")],
        {
          stdio: ["ignore", "ignore", "pipe", "ipc"],
          env: {
            PATH: process.env.PATH,
            HOME: root,
            CAKE_HOME: root,
            PI_CODING_AGENT_DIR: join(root, "pi"),
            PROJECT: project,
            MODE: mode,
            CAKE_SOURCE_LAUNCH: JSON.stringify({
              ...launch,
              root: "/checkout",
              builds: "/builds",
              directory,
            }),
          },
        },
      );
    },
  });
  expect(await cake.done).toBe(0);
  const versions = await Promise.all(
    ["application.json", "session-families.json"].map(
      async (name) => JSON.parse(await readFile(join(state, name), "utf8")).version,
    ),
  );
  return {
    started: launches.map(({ directory }) => directory),
    results: (await readFile(join(root, "results.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
    versions,
    journals: (await readdir(state)).filter((file) => file.endsWith(".journal")).length,
  };
}

const trialTurns = ["trial-0", "trial-1", "trial-2"];

it.each(["exit", "kill"] as const)(
  "returns to a build without journals after a trial that saved records and to-dos (%s)",
  async (mode) => {
    const { started, results, versions, journals } = await update(mode);
    expect(started).toEqual(["/previous", "/update", "/previous"]);
    expect(results).toEqual([
      { mode: "previous", turns: [], open: 55, done: 5 },
      { mode, turns: trialTurns, open: 52 },
      {
        mode: "previous",
        turns: trialTurns,
        open: 52,
        done: 8,
        failure: "The new version stopped while it was starting.",
      },
    ]);
    expect(versions).toEqual([12, 13]);
    expect(journals).toBe(0);
  },
  60_000,
);

it("starts journals once the launcher has accepted the update", async () => {
  const { started, results, versions, journals } = await update("accept");
  expect(started).toEqual(["/previous", "/update"]);
  expect(results.at(-1)).toEqual({
    mode: "accept",
    turns: [...trialTurns, "accepted-0", "accepted-1", "accepted-2"],
    open: 49,
  });
  expect(versions).toEqual([13, 14]);
  expect(journals).toBe(2);
}, 60_000);
