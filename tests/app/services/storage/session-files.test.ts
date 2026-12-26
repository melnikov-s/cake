import type * as fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Effect, Stream } from "effect";
import {
  findSessionFilesByIds,
  hasSessionFileById,
  findSessionFileById,
  findSessionFileMetadataById,
  sessionDirectoryPath,
  sessionFileIdsAt,
  streamSessionFileIds,
  streamSessionFiles,
} from "../../../../src/services/storage/session-files";
import { streamWorkspaceSessions } from "../../../../src/services/pi/runtime/session-discovery";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>();
  return { ...fs, stat: vi.fn(fs.stat), readdir: vi.fn(fs.readdir) };
});

const roots: string[] = [];
const timestamp = "2026-01-01T00-00-00-000Z";
const modifiedAt = new Date("2026-02-01T00:00:00.000Z");
const filename = (id: string) => `${timestamp}_${id}.jsonl`;
const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-session-files-"));
  roots.push(root);
  return { workingDirectory: join(root, "project"), root, direct: true };
};
const collect = (input: Parameters<typeof streamSessionFiles>[0]) =>
  Effect.runPromise(streamSessionFiles(input).pipe(Stream.runCollect));
const statPaths = () => vi.mocked(stat).mock.calls.map(([path]) => String(path));

afterEach(async () => {
  vi.mocked(stat).mockReset();
  // Restore the real implementation, including after an injected stat failure.
  const fs = await vi.importActual<typeof fsPromises>("node:fs/promises");
  vi.mocked(stat).mockImplementation(fs.stat);
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("session metadata filename exclusions", () => {
  it("avoids excluded stats and preserves included metadata and enumeration order across batches", async () => {
    const input = await fixture();
    const ids = Array.from({ length: 100 }, (_, index) => `session-${index}`);
    await Promise.all(
      ids.map(async (id) => {
        const path = join(input.root, filename(id));
        await writeFile(path, "");
        await utimes(path, modifiedAt, modifiedAt);
      }),
    );
    vi.mocked(stat).mockClear();
    const all = await collect(input);
    expect(all).toHaveLength(100);
    expect(statPaths()).toHaveLength(100);
    const excludedSessionIds = ids.slice(0, 65);
    vi.mocked(stat).mockClear();
    const included = await collect({ ...input, excludedSessionIds });
    expect(included).toEqual(all.filter((item) => !excludedSessionIds.includes(item.id)));
    expect(included).toHaveLength(35);
    for (const item of included) {
      expect(item).toEqual({
        id: item.id,
        path: join(input.root, filename(item.id)),
        createdAt: "2026-01-01T00:00:00.000Z",
        modifiedAt: modifiedAt.toISOString(),
      });
    }
    expect(statPaths().sort()).toEqual(included.map((item) => item.path).sort());
  });

  it("passes workspace exclusions down before stat and title reads", async () => {
    const input = await fixture();
    await writeFile(join(input.root, filename("excluded")), "unreadable transcript");
    vi.mocked(stat).mockClear();
    const sessions = await Effect.runPromise(
      streamWorkspaceSessions(input.workingDirectory, input.root, {
        direct: true,
        excludedSessionIds: ["excluded"],
      }).pipe(Stream.runCollect),
    );
    expect(sessions).toEqual([]);
    expect(stat).not.toHaveBeenCalled();
  });

  it("excludes exact parsed IDs, not suffixes, and still stats malformed JSONL names", async () => {
    const input = await fixture();
    const names = [
      filename("excluded"),
      filename("not-excluded"),
      "malformed_excluded.jsonl",
      "2026-13-01T00-00-00-000Z_excluded.jsonl",
      "unrelated.txt",
    ];
    await Promise.all(names.map((name) => writeFile(join(input.root, name), "")));
    await mkdir(join(input.root, filename("directory")));
    vi.mocked(stat).mockClear();
    const metadata = await collect({ ...input, excludedSessionIds: ["excluded"] });
    expect(metadata.map((item) => item.id)).toEqual(["not-excluded"]);
    expect(statPaths().sort()).toEqual(
      names
        .slice(1, 4)
        .map((name) => join(input.root, name))
        .sort(),
    );
  });

  it.each([filename("included"), "malformed_excluded.jsonl"])(
    "preserves stat errors for %s even with exclusions",
    async (name) => {
      const input = await fixture();
      await writeFile(join(input.root, name), "");
      const error = Object.assign(new Error("stat failed"), { code: "EACCES" });
      vi.mocked(stat).mockRejectedValueOnce(error);
      await expect(collect({ ...input, excludedSessionIds: ["excluded"] })).rejects.toThrow(
        "stat failed",
      );
    },
  );

  it("keeps missing directories empty and propagates other directory errors", async () => {
    const input = await fixture();
    expect(await collect({ ...input, root: join(input.root, "missing") })).toEqual([]);
    const file = join(input.root, "not-directory");
    await writeFile(file, "");
    await expect(collect({ ...input, root: file })).rejects.toThrow("ENOTDIR");
  });
});

describe("exact session file lookups remain fresh", () => {
  it("checks recovery presence without title parsing and rejects empty originals", async () => {
    const input = await fixture();
    expect(await hasSessionFileById("session", input)).toBe(false);
    const file = join(input.root, filename("session"));
    await writeFile(file, "");
    await expect(hasSessionFileById("session", input)).rejects.toThrow("nonempty regular file");
    await writeFile(file, "Body parsing belongs to runtime construction");
    expect(await hasSessionFileById("session", input)).toBe(true);
    await writeFile(join(input.root, "malformed_session.jsonl"), "retained evidence");
    await expect(hasSessionFileById("session", input)).rejects.toThrow(
      "Session ID collision detected",
    );
    await rm(file);
    // Keep the old catalog's filename eligibility; malformed-only history isn't new-session authority.
    expect(await hasSessionFileById("session", input)).toBe(false);
  });
  it("batches selected IDs in one directory read without statting unrelated history", async () => {
    const input = await fixture();
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        writeFile(join(input.root, filename(`session-${i}`)), ""),
      ),
    );
    vi.mocked(readdir).mockClear();
    vi.mocked(stat).mockClear();
    const files = await findSessionFilesByIds(
      new Set(["session-1", "session-20", "missing"]),
      input,
      new AbortController().signal,
    );
    expect([...files.keys()].sort()).toEqual(["session-1", "session-20"]);
    expect(readdir).toHaveBeenCalledTimes(1);
    expect(stat).not.toHaveBeenCalled();
    await rm(join(input.root, filename("session-1")));
    const fresh = await findSessionFilesByIds(
      new Set(["session-1"]),
      input,
      new AbortController().signal,
    );
    expect(fresh.size).toBe(0);
  });

  it("observes a missing directory, new files, duplicates and deletions on successive calls", async () => {
    const input = await fixture();
    const directory = join(input.root, "sessions");
    const lookup = { ...input, root: directory };
    expect(await findSessionFileById("session", lookup)).toBeUndefined();
    await mkdir(directory);
    expect(await findSessionFileById("session", lookup)).toBeUndefined();
    const path = join(directory, filename("session"));
    await writeFile(path, "");
    await utimes(path, modifiedAt, modifiedAt);
    expect(await findSessionFileById("session", lookup)).toBe(path);
    expect(await findSessionFileMetadataById("session", lookup)).toEqual({
      id: "session",
      path,
      createdAt: "2026-01-01T00:00:00.000Z",
      modifiedAt: modifiedAt.toISOString(),
    });
    // Exact lookup historically matches suffixes even with a malformed timestamp.
    const duplicate = join(directory, "malformed_session.jsonl");
    await writeFile(duplicate, "");
    await expect(findSessionFileById("session", lookup)).rejects.toThrow(
      "Session ID collision detected: session",
    );
    await expect(findSessionFileMetadataById("session", lookup)).rejects.toThrow(
      "Session ID collision detected: session",
    );
    await expect(
      findSessionFilesByIds(new Set(["session"]), lookup, new AbortController().signal),
    ).rejects.toThrow("Session ID collision detected: session");
    await rm(path);
    expect(await findSessionFileById("session", lookup)).toBe(duplicate);
    expect(
      await findSessionFilesByIds(new Set(["session"]), lookup, new AbortController().signal),
    ).toEqual(new Map([["session", duplicate]]));
    expect(await findSessionFileMetadataById("session", lookup)).toBeUndefined();
    await rm(duplicate);
    expect(await findSessionFileById("session", lookup)).toBeUndefined();
    expect(await findSessionFileMetadataById("session", lookup)).toBeUndefined();
  });

  it("does not confuse ID suffixes or directories with exact matches", async () => {
    const input = await fixture();
    await writeFile(join(input.root, filename("not-session")), "");
    await mkdir(join(input.root, filename("session")));
    expect(await findSessionFileById("session", input)).toBeUndefined();
    expect(await findSessionFileById("not-session", input)).toBe(
      join(input.root, filename("not-session")),
    );
  });

  it("propagates non-missing directory errors", async () => {
    const input = await fixture();
    const file = join(input.root, "not-directory");
    await writeFile(file, "");
    await expect(findSessionFileById("session", { ...input, root: file })).rejects.toThrow(
      "ENOTDIR",
    );
  });
});

describe("session IDs of many Working Directories", () => {
  const signal = () => new AbortController().signal;
  const add = async (workingDirectory: string, root: string, id: string) => {
    const directory = sessionDirectoryPath({ workingDirectory, root });
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, filename(id)), "");
  };
  const oneAtATime = (workingDirectory: string, root: string) =>
    Effect.runPromise(streamSessionFileIds({ workingDirectory, root }).pipe(Stream.runCollect));

  it("answers in the given order, including paths that share a directory or differ in case", async () => {
    const { root } = await fixture();
    const sessions = join(root, "sessions");
    const paths = ["one/two", "one-two", "three", "Three", "four", "fünf", "six"].map((name) =>
      join(root, name),
    );
    await add(paths[0]!, sessions, "shared");
    await add(paths[2]!, sessions, "lower");
    await add(paths[5]!, sessions, "umlaut");
    const locations = paths.map((workingDirectory) => ({ workingDirectory, root: sessions }));
    const found = await sessionFileIdsAt(locations, signal());
    expect(found).toEqual(await Promise.all(paths.map((path) => oneAtATime(path, sessions))));
    expect(found[0]).toEqual(["shared"]);
    expect(found[1]).toEqual(["shared"]);
    expect(found[2]).toEqual(["lower"]);
    expect(found[4]).toEqual([]);
    expect(found[5]).toEqual(["umlaut"]);
  });

  it("finds nothing without a session root, and new sessions on the next call", async () => {
    const { root } = await fixture();
    const sessions = join(root, "sessions");
    const locations = ["one", "two"].map((name) => ({
      workingDirectory: join(root, name),
      root: sessions,
    }));
    expect(await sessionFileIdsAt(locations, signal())).toEqual([[], []]);
    await add(join(root, "two"), sessions, "created");
    expect(await sessionFileIdsAt(locations, signal())).toEqual([[], ["created"]]);
  });

  describe("repeated calls", () => {
    // Directories count as settled once the clock is well past their last change.
    const settle = () => vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    const listed = async (locations: Parameters<typeof sessionFileIdsAt>[0]) => {
      vi.mocked(readdir).mockClear();
      const ids = await sessionFileIdsAt(locations, signal());
      const directories = vi.mocked(readdir).mock.calls.map(([path]) => String(path));
      return { ids, relisted: directories.filter((path) => path !== locations[0]?.root) };
    };
    const twoLocations = async () => {
      const { root } = await fixture();
      const sessions = join(root, "sessions");
      const [one, two] = [join(root, "one"), join(root, "two")];
      await add(one, sessions, "first");
      await add(two, sessions, "second");
      return {
        one,
        two,
        sessions,
        locations: [one, two].map((workingDirectory) => ({ workingDirectory, root: sessions })),
        directory: sessionDirectoryPath({ workingDirectory: one, root: sessions }),
      };
    };
    afterEach(() => vi.restoreAllMocks());

    it("lists only the directories that changed", async () => {
      const { one, sessions, locations, directory } = await twoLocations();
      settle();
      expect((await listed(locations)).relisted).toHaveLength(2);
      expect(await listed(locations)).toEqual({ ids: [["first"], ["second"]], relisted: [] });

      await add(one, sessions, "added");
      const added = await listed(locations);
      expect(added.relisted).toEqual([directory]);
      expect(added.ids.map((ids) => ids.toSorted())).toEqual([["added", "first"], ["second"]]);

      await rm(join(directory, filename("first")));
      expect(await listed(locations)).toEqual({
        ids: [["added"], ["second"]],
        relisted: [directory],
      });

      await rename(join(directory, filename("added")), join(directory, filename("renamed")));
      expect((await listed(locations)).ids).toEqual([["renamed"], ["second"]]);
    });

    it("follows a directory that is removed, recreated or replaced", async () => {
      const { one, sessions, locations, directory } = await twoLocations();
      settle();
      await listed(locations);
      await rename(directory, `${directory}-moved`);
      expect((await listed(locations)).ids).toEqual([[], ["second"]]);
      await add(one, sessions, "recreated");
      expect((await listed(locations)).ids).toEqual([["recreated"], ["second"]]);
      await rm(directory, { recursive: true });
      await rename(`${directory}-moved`, directory);
      expect((await listed(locations)).ids).toEqual([["first"], ["second"]]);
    });

    it("notices a change even when the modification time is put back", async () => {
      const { one, sessions, locations, directory } = await twoLocations();
      await utimes(directory, modifiedAt, modifiedAt);
      settle();
      await listed(locations);
      await add(one, sessions, "added");
      await utimes(directory, modifiedAt, modifiedAt);
      expect((await listed(locations)).ids[0]?.toSorted()).toEqual(["added", "first"]);
    });

    it("lists a directory again while its last change is recent", async () => {
      const { locations } = await twoLocations();
      expect((await listed(locations)).relisted).toHaveLength(2);
      expect((await listed(locations)).relisted).toHaveLength(2);
    });
  });

  it("fails when an existing directory cannot be read, rather than leaving out its sessions", async () => {
    const { root } = await fixture();
    const sessions = join(root, "sessions");
    const locations = ["one", "two"].map((name) => ({
      workingDirectory: join(root, name),
      root: sessions,
    }));
    await add(join(root, "one"), sessions, "readable");
    await writeFile(
      sessionDirectoryPath({ workingDirectory: join(root, "two"), root: sessions }),
      "not a directory",
    );
    await expect(sessionFileIdsAt(locations, signal())).rejects.toMatchObject({ code: "ENOTDIR" });
  });
});
