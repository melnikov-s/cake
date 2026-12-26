import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Effect, Stream } from "effect";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { piProjectSessionDirectory } from "../../../../src/services/pi/PiPaths";
import {
  findSessionFileById,
  findSessionFileMetadataById,
  sessionFileIdsAt,
  streamSessionFileIds,
  streamSessionFiles,
  workingDirectorySessionPath,
} from "../../../../src/services/storage/session-files";
import { streamWorkspaceSessions } from "../../../../src/services/pi/runtime/session-discovery";

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "cake-shared-pi-paths-"));
  roots.push(root);
  const agent = join(root, "agent");
  const cwd = join(root, "project");
  await mkdir(agent);
  await mkdir(join(cwd, ".pi"), { recursive: true });
  vi.stubEnv("PI_CODING_AGENT_DIR", agent);
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "");
  return { root, agent, cwd, sessionsRoot: join(agent, "sessions") };
}
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("Shared Pi session routing", () => {
  it("honors environment over pre-trust project settings over global settings, without rewriting configuration", async () => {
    const f = await fixture();
    const global = join(f.agent, "settings.json");
    const project = join(f.cwd, ".pi", "settings.json");
    await writeFile(global, '{"sessionDir":"./global-sessions"}');
    expect(workingDirectorySessionPath(f.cwd, f.sessionsRoot)).toBe(join(f.cwd, "global-sessions"));
    await writeFile(
      project,
      '{"sessionDir":"./project-sessions","extensions":["/must-not-execute.ts"]}',
    );
    expect(workingDirectorySessionPath(f.cwd, f.sessionsRoot)).toBe(
      join(f.cwd, "project-sessions"),
    );
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "~/shared-pi-sessions");
    expect(piProjectSessionDirectory(f.cwd, f.sessionsRoot)).toEqual({
      directory: join(homedir(), "shared-pi-sessions"),
      shared: true,
    });
    expect(await readFile(global, "utf8")).toBe('{"sessionDir":"./global-sessions"}');
    expect(await readFile(project, "utf8")).toBe(
      '{"sessionDir":"./project-sessions","extensions":["/must-not-execute.ts"]}',
    );
    // Cake's auxiliary and old archive roots never follow project Pi overrides.
    expect(piProjectSessionDirectory(f.cwd, join(f.root, "archive")).shared).toBe(false);
  });

  it("parses Pi settings once, then again only after a settings file changes", async () => {
    const f = await fixture();
    const project = join(f.cwd, ".pi", "settings.json");
    const settings = vi.spyOn(SettingsManager, "create");
    const directory = workingDirectorySessionPath(f.cwd, f.sessionsRoot);
    await mkdir(directory, { recursive: true });
    for (let index = 0; index < 100; index++)
      await writeFile(join(directory, `2026-01-01T00-00-00-000Z_${index}.jsonl`), "");
    const input = { workingDirectory: f.cwd, root: f.sessionsRoot };
    expect(
      await Effect.runPromise(streamSessionFileIds(input).pipe(Stream.runCollect)),
    ).toHaveLength(100);
    expect(await Effect.runPromise(streamSessionFiles(input).pipe(Stream.runCollect))).toHaveLength(
      100,
    );
    expect((await findSessionFileMetadataById("0", input))?.id).toBe("0");
    expect(settings).toHaveBeenCalledTimes(1);

    await writeFile(project, '{"sessionDir":"./a"}');
    expect(workingDirectorySessionPath(f.cwd, f.sessionsRoot)).toBe(join(f.cwd, "a"));
    // A same-size rewrite is still a change.
    await writeFile(project, '{"sessionDir":"./b"}');
    expect(workingDirectorySessionPath(f.cwd, f.sessionsRoot)).toBe(join(f.cwd, "b"));
    await writeFile(join(f.agent, "settings.json"), '{"theme":"dark"}');
    expect(workingDirectorySessionPath(f.cwd, f.sessionsRoot)).toBe(join(f.cwd, "b"));
    await rm(project);
    expect(workingDirectorySessionPath(f.cwd, f.sessionsRoot)).toBe(directory);
    expect(settings).toHaveBeenCalledTimes(5);
  });

  it("filters custom shared directories by Pi's header cwd for lookup and active discovery", async () => {
    const f = await fixture();
    const custom = join(f.root, "all-project-sessions");
    await mkdir(custom);
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", custom);
    for (const [id, cwd] of [
      ["own", f.cwd],
      ["other", join(f.root, "other-project")],
    ]) {
      await writeFile(
        join(custom, `2026-01-01T00-00-00-000Z_${id}.jsonl`),
        `${JSON.stringify({ type: "session", version: 3, id, cwd, timestamp: "2026-01-01T00:00:00.000Z" })}\n`,
      );
    }
    expect(
      await findSessionFileById("own", { workingDirectory: f.cwd, root: f.sessionsRoot }),
    ).toContain("own.jsonl");
    expect(
      await findSessionFileById("other", { workingDirectory: f.cwd, root: f.sessionsRoot }),
    ).toBeUndefined();
    const sessions = await Effect.runPromise(
      Stream.runCollect(streamWorkspaceSessions(f.cwd, f.sessionsRoot)),
    );
    expect(sessions.map((session) => session.id)).toEqual(["own"]);
    const paths = [f.cwd, join(f.root, "other-project"), join(f.root, "without-sessions")];
    expect(
      await sessionFileIdsAt(
        paths.map((workingDirectory) => ({ workingDirectory, root: f.sessionsRoot })),
        new AbortController().signal,
      ),
    ).toEqual([["own"], ["other"], []]);
    const excluded = await Effect.runPromise(
      Stream.runCollect(
        streamWorkspaceSessions(f.cwd, f.sessionsRoot, { excludedSessionIds: ["own"] }),
      ),
    );
    expect(excluded).toEqual([]);
  });
});
