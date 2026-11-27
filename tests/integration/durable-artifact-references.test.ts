import { renameSync } from "node:fs";
import {
  appendFile,
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeDurableArtifactReferenceReader } from "../../src/services/pi/runtime/durable-artifact-references";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const pointer = (lineageId: string) => ({
  protocol: "cake.artifact/v1",
  lineageId,
  revision: 1,
  kind: "request",
  digest: "a".repeat(64),
  stableRef: `cake://artifact/${lineageId}`,
  exactRef: `cake://artifact/${lineageId}@r1`,
});

function createSession(cwd: string, directory: string, text = "Historical artifact") {
  const manager = SessionManager.create(cwd, directory);
  // Pi starts persisting after the first assistant message.
  manager.appendMessage({
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-responses",
    provider: "openai",
    model: "fixture",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1,
  });
  return manager;
}

async function session() {
  const root = await mkdtemp(join(tmpdir(), "cake-durable-artifact-references-"));
  roots.push(root);
  const cwd = join(root, "project");
  const sessionRoot = join(root, "sessions");
  const directory = cakeWorkspaceSessionDirectory(cwd, sessionRoot);
  const manager = createSession(cwd, directory);
  return { manager, cwd, sessionRoot, directory };
}

function persistedPath(manager: SessionManager) {
  const file = manager.getSessionFile();
  if (!file) throw new Error("Fixture did not persist the session");
  return file;
}

async function reader(options: Parameters<typeof makeDurableArtifactReferenceReader>[0] = {}) {
  const load = await Effect.runPromise(makeDurableArtifactReferenceReader(options));
  return (roots: ReadonlyArray<string>) => Effect.runPromise(load(roots));
}

describe("durable artifact reachability", () => {
  it("enumerates retired request references in old and current formats, including inactive branches", async () => {
    const { manager, sessionRoot } = await session();
    const branchPoint = manager.getLeafId();
    manager.appendCustomEntry("cake.artifact/v1", {
      protocol: "cake.artifact/v1",
      artifactId: "old-request",
      sessionId: manager.getSessionId(),
      revision: 1,
      kind: "request",
      digest: "a".repeat(64),
      fallback: { markdown: "Historical request" },
    });
    if (!branchPoint) throw new Error("Missing branch point");
    manager.branch(branchPoint);
    manager.appendCustomEntry("cake.artifact/v1", pointer("current-request"));

    const load = await reader();
    const references = await load([sessionRoot]);
    expect(references.sessionIds).toEqual([manager.getSessionId()]);
    expect([...references.lineageIds].sort()).toEqual(["current-request", "old-request"]);
  });

  it("still fails closed when a retired reference is actually malformed", async () => {
    const { manager, sessionRoot } = await session();
    manager.appendCustomEntry("cake.artifact/v1", {
      ...pointer("broken-request"),
      exactRef: "cake://artifact/other@r1",
    });
    const load = await reader();
    await expect(load([sessionRoot])).rejects.toThrow(
      "Malformed durable cake.artifact/v1 Pi entry",
    );
  });

  it("opens each original once cold, never builds Pi search text, and opens only changed files later", async () => {
    const { manager, cwd, sessionRoot, directory } = await session();
    const dialogue = "ordinary dialogue mentioning cake.artifact/v1 ".padEnd(512 * 1024, "x");
    // The original fixture session is replaced with a full-sized session as well.
    await rm(persistedPath(manager));
    const sessions = Array.from({ length: 48 }, () => createSession(cwd, directory, dialogue));
    const paths = sessions.map(persistedPath);
    const bytes = (await Promise.all(paths.map((file) => stat(file)))).reduce(
      (total, file) => total + file.size,
      0,
    );
    const list = vi.spyOn(SessionManager, "listAll");
    const open = vi.spyOn(SessionManager, "open");
    const reads: { path: string; bytesRead: number }[] = [];
    const load = await reader({ measured: (read) => reads.push(read) });
    const cold = await load([sessionRoot]);
    expect(cold.lineageIds).toEqual([]);
    expect(new Set(cold.sessionIds)).toEqual(
      new Set(sessions.map((session) => session.getSessionId())),
    );
    expect(reads).toHaveLength(48);
    expect(reads.reduce((total, read) => total + read.bytesRead, 0)).toBe(bytes);
    expect(bytes).toBeGreaterThan(24 * 1024 * 1024);

    reads.length = 0;
    expect(await load([sessionRoot])).toEqual(cold);
    expect(reads).toEqual([]);

    const changed = sessions[0]!;
    const changedPath = persistedPath(changed);
    // Noncanonical key order/escaping and ordinary dialogue that merely mentions
    // the protocol do not affect authoritative entry recognition.
    await appendFile(
      changedPath,
      `${JSON.stringify({
        data: pointer("new-reference"),
        customType: "cake.artifact/v1",
        type: "custom",
        id: "123abc45",
        parentId: changed.getLeafId(),
        timestamp: "2026-11-01T00:00:00.000Z",
      }).replace('"type"', '"ty\\u0070e"')}\n`,
    );
    expect((await load([sessionRoot])).lineageIds).toEqual(["new-reference"]);
    expect(reads).toEqual([{ path: changedPath, bytesRead: (await stat(changedPath)).size }]);
    expect(list).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("rejects missing, corrupt, symlinked, and colliding inputs after a warm scan", async () => {
    const { manager, sessionRoot, directory } = await session();
    const original = persistedPath(manager);
    const other = join(directory, "other.jsonl");
    const load = await reader();
    expect((await load([sessionRoot])).sessionIds).toEqual([manager.getSessionId()]);
    await expect(load([sessionRoot, join(sessionRoot, "missing")])).rejects.toThrow("ENOENT");
    await copyFile(original, other);
    await expect(load([sessionRoot])).rejects.toThrow("Pi Session ID collision");
    await rm(other);
    await symlink(original, other);
    await expect(load([sessionRoot])).rejects.toThrow("symlink");
    await rm(other);
    await writeFile(other, "");
    await expect(load([sessionRoot])).rejects.toThrow("Missing Pi session header");
    await rm(other);
    await appendFile(original, '{"type":"custom","customType":"cake.artifact/v1"');
    await expect(load([sessionRoot])).rejects.toThrow("malformed Pi session entry");
  });

  it("rejects stale discovery when a transcript moves after its body was read", async () => {
    const { manager, sessionRoot, directory } = await session();
    const original = persistedPath(manager);
    const nested = join(directory, "nested");
    await mkdir(nested);
    const stale = await reader({
      measured: () => {
        renameSync(original, join(nested, "moved.jsonl"));
      },
    });
    await expect(stale([sessionRoot])).rejects.toThrow("ENOENT");
    const load = await reader();
    expect((await load([sessionRoot])).sessionIds).toEqual([manager.getSessionId()]);
  });
});
