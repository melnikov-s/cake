import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { NodeChildProcessSpawner, NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Context, Effect, Fiber, FileSystem, Layer, PlatformError, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { makeGitLive } from "../../../../src/services/git/GitLive";
import { SourceBuilds } from "../../../../src/services/source-builds/SourceBuilds";
import { makeSourceBuildsLive } from "../../../../src/services/source-builds/SourceBuildsLive";

let directory: string;
let root: string;
let builds: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Cake", "-c", "user.email=cake@test", ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const commit = (name: string, content = name) => {
  writeFileSync(join(root, name), content);
  git("add", "-A");
  git("commit", "-qm", name);
  return git("rev-parse", "HEAD");
};

const buildScript = `
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("out");
writeFileSync("out/built.json", JSON.stringify({ mode: process.argv[2], commit: process.env.CAKE_BUILD_COMMIT }));
`;

beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), "cake-source-builds-")));
  root = join(directory, "checkout");
  builds = join(directory, "builds");
  mkdirSync(join(root, "scripts"), { recursive: true });
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "scripts/build.mjs"), buildScript);
  commit("pnpm-lock.yaml", "first");
  // Installing for real needs the network. This one records which lockfile it was given.
  const pnpm = join(directory, "bin/pnpm");
  mkdirSync(join(directory, "bin"));
  writeFileSync(
    pnpm,
    '#!/bin/sh\n[ "$(cat pnpm-lock.yaml)" = broken ] && { echo "ERR broken lockfile"; exit 1; }\nmkdir node_modules && cp pnpm-lock.yaml node_modules/lock.yaml\n',
  );
  chmodSync(pnpm, 0o755);
  vi.stubEnv("PATH", `${join(directory, "bin")}:${process.env.PATH}`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

const live = (running: string, runningCommit: string) =>
  makeSourceBuildsLive({
    root,
    builds,
    directory: running,
    build: { commit: runningCommit, mode: "slim" },
  }).pipe(
    Layer.provide(makeGitLive()),
    Layer.provideMerge(
      NodeChildProcessSpawner.layer.pipe(
        Layer.provideMerge(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
      ),
    ),
  );
const withBuilds = <A, E>(
  use: (service: SourceBuilds["Service"]) => Effect.Effect<A, E, never>,
  runningCommit = git("rev-parse", "HEAD"),
  running = "/run",
) => Effect.flatMap(SourceBuilds, use).pipe(Effect.provide(live(running, runningCommit)));

it.live("counts the commits after the running build, and only on its branch", () =>
  Effect.gen(function* () {
    const first = git("rev-parse", "HEAD");
    expect(yield* withBuilds((it) => it.newerCommits(), first)).toBe(0);
    commit("a");
    const second = commit("b");
    expect(yield* withBuilds((it) => it.newerCommits(), first)).toBe(2);
    git("checkout", "-q", first);
    expect(yield* withBuilds((it) => it.newerCommits(), second)).toBe(0);
    commit("elsewhere");
    expect(yield* withBuilds((it) => it.newerCommits(), second)).toBe(0);
    expect(yield* withBuilds((it) => it.newerCommits(), "0".repeat(40))).toBe(0);
  }),
);

it.live("tells about a new commit when it is made", () =>
  withBuilds((service) =>
    Effect.gen(function* () {
      // Stream subscription first resolves the Git directory asynchronously. The real Node
      // watcher, not the fork of the reader, marks the point at which a commit is observable.
      const watches = () =>
        process.getActiveResourcesInfo().filter((kind) => kind === "FSEventWrap").length;
      const before = watches();
      const change = yield* service.checkoutChanges().pipe(Stream.runHead, Effect.forkChild);
      yield* Effect.promise(() => vi.waitFor(() => expect(watches()).toBeGreaterThan(before)));
      commit("a");
      expect((yield* Fiber.join(change).pipe(Effect.timeout("5 seconds")))._tag).toBe("Some");
    }),
  ),
);

it.live("builds the latest commit with its own lockfile and leaves the checkout alone", () =>
  Effect.gen(function* () {
    const head = commit("pnpm-lock.yaml", "second");
    writeFileSync(join(root, "unfinished.ts"), "not committed");
    const steps: string[] = [];
    const built = yield* withBuilds((service) =>
      service.build((step) => Effect.sync(() => void steps.push(step))),
    );
    expect(steps).toEqual(["dependencies", "build"]);
    expect(JSON.parse(readFileSync(join(built, "out/built.json"), "utf8"))).toEqual({
      mode: "slim",
      commit: head,
    });
    expect(readFileSync(join(built, "node_modules/lock.yaml"), "utf8")).toBe("second");
    expect(existsSync(join(built, "unfinished.ts"))).toBe(false);
    expect(readdirSync(root).sort()).toEqual([
      ".git",
      "pnpm-lock.yaml",
      "scripts",
      "unfinished.ts",
    ]);
  }),
);

it.live.each([
  ["pnpm-lock.yaml", "broken", "dependencies could not be installed", "ERR broken lockfile"],
  [
    "scripts/build.mjs",
    'throw new Error("No such module")',
    "could not be built",
    "No such module",
  ],
] as const)("says why when %s is broken, and keeps nothing", ([file, content, message, details]) =>
  Effect.gen(function* () {
    commit(file, content);
    const error = yield* withBuilds((service) => service.build(() => Effect.void)).pipe(
      Effect.flip,
    );
    expect(error.message).toContain(message);
    expect(error.details).toContain(details);
    expect(readdirSync(builds)).toEqual(["update.log"]);
  }),
);

it.live("keeps the running update for the next start and deletes the others", () =>
  Effect.gen(function* () {
    const head = git("rev-parse", "HEAD");
    const running = join(builds, "new");
    mkdirSync(join(builds, "old/node_modules"), { recursive: true });
    mkdirSync(running);
    yield* withBuilds((service) => service.selectRunning(), head, running);
    expect(existsSync(join(builds, "old"))).toBe(true);
    yield* withBuilds((service) => service.deleteOthers(), head, running);
    expect(readdirSync(builds).sort()).toEqual(["installed.json", basename(running)].sort());
    expect(JSON.parse(readFileSync(join(builds, "installed.json"), "utf8"))).toEqual({
      directory: running,
      commit: head,
    });
  }),
);

it.live("fails when it can't name the running update for the next start", () =>
  Effect.gen(function* () {
    const running = join(builds, "new");
    mkdirSync(running, { recursive: true });
    mkdirSync(join(builds, "installed.json"));
    const error = yield* withBuilds((service) => service.selectRunning(), undefined, running).pipe(
      Effect.flip,
    );
    expect(error.message).toContain("could not keep this version");
    expect(readdirSync(builds).sort()).toEqual(["installed.json", "new"]);
  }),
);

it.live("no longer names an update when Cake runs from the checkout's own build", () =>
  Effect.gen(function* () {
    mkdirSync(builds);
    writeFileSync(join(builds, "installed.json"), "{}");
    yield* withBuilds((service) => service.selectRunning());
    expect(readdirSync(builds)).toEqual([]);
  }),
);

it.live(
  "syncs the files of an update once, before it is named, and tries again after a failure",
  () =>
    Effect.gen(function* () {
      const running = join(builds, "new");
      const installed = join(builds, "installed.json");
      mkdirSync(running, { recursive: true });
      const faults = { sync: true, directory: false };
      const events: string[] = [];
      const platform = Layer.effectContext(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          return Context.make(FileSystem.FileSystem, {
            ...fs,
            rename: (from, to) =>
              fs.rename(from, to).pipe(Effect.tap(() => Effect.sync(() => events.push("named")))),
            open: (path, options) =>
              path !== builds
                ? fs.open(path, options)
                : Effect.suspend(() => {
                    events.push("directory");
                    return faults.directory
                      ? Effect.fail(
                          PlatformError.systemError({
                            _tag: "Unknown",
                            module: "test",
                            method: "sync",
                          }),
                        )
                      : fs.open(path, options);
                  }),
          } satisfies FileSystem.FileSystem).pipe(
            Context.add(ChildProcessSpawner.ChildProcessSpawner, {
              ...spawner,
              exitCode: (command) => {
                expect(command).toMatchObject({ command: "/bin/sync" });
                events.push("files");
                return Effect.succeed(ChildProcessSpawner.ExitCode(faults.sync ? 1 : 0));
              },
            }),
          );
        }),
      ).pipe(
        Layer.provide(
          NodeChildProcessSpawner.layer.pipe(
            Layer.provideMerge(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
          ),
        ),
      );
      const select = () => {
        events.length = 0;
        return Effect.flatMap(SourceBuilds, (service) => service.selectRunning()).pipe(
          Effect.provide(
            makeSourceBuildsLive({
              root,
              builds,
              directory: running,
              build: { commit: "abc", mode: "slim" },
            }).pipe(
              Layer.provide(makeGitLive()),
              Layer.provide(platform),
              Layer.provide(NodePath.layer),
            ),
          ),
        );
      };
      expect((yield* Effect.flip(select())).details).toContain("exit code 1");
      expect(events).toEqual(["files"]);
      expect(existsSync(installed)).toBe(false);

      // Named, but the name may not survive a power loss.
      faults.sync = false;
      faults.directory = true;
      yield* Effect.flip(select());
      expect(events).toEqual(["files", "named", "directory"]);
      yield* Effect.flip(select());
      expect(events).toEqual(["directory"]);

      faults.directory = false;
      yield* select();
      expect(events).toEqual(["directory"]);

      // Another build was named in between, such as one that the launcher returned to.
      writeFileSync(installed, JSON.stringify({ directory: join(builds, "old"), commit: "def" }));
      yield* select();
      expect(events).toEqual(["files", "named", "directory"]);
      expect(JSON.parse(readFileSync(installed, "utf8"))).toEqual({
        directory: running,
        commit: "abc",
      });
    }),
);
