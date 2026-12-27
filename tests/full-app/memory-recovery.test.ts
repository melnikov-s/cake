import { appendFile, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { fixtureAnswer } from "../fixtures/pi-model";
import {
  askProjectChat,
  dialogue,
  finish,
  lookUp,
  match,
  received,
  run,
  saveOldSession,
  topicOf,
} from "./harness/memory";
import { type RunningCake, startCake } from "./harness/start-cake";

// Adapter for source-level evidence. The observable contract is coverage, progress and work,
// not a particular checkpoint representation, index layout, batch size or scheduling strategy.
async function health(cake: RunningCake, sessionId: string) {
  const turn = await run(cake, await askProjectChat(cake), "memory.health", { sessionId });
  const report = received(turn);
  await finish(turn);
  expect(report).toMatch(/^\s*\{/);
  return JSON.parse(report) as {
    status: "verified" | "unknown" | "gap";
    checkpoint: string;
    fingerprint: string;
    // Cumulative work on this source, including background reconciliation, across restarts.
    bytesRead: number;
    scans: number;
    batches: number;
    largestBatchBytes: number;
  };
}

it("backfills never-opened resolved history without importing hidden context, tool results or system notices", async () => {
  let sessionId = "";
  const cake = await startCake({
    files: async (folders) => {
      const old = saveOldSession(
        { ...folders, piSessions: folders.piResolvedSessions },
        "Archived pantry",
        ["Teak cabinet.", "Teak noted."],
      );
      sessionId = old.getSessionId();
      old.appendCustomMessageEntry("system-notice", "Private teak notice.", true);
      old.appendCustomMessageEntry("context", "Copied teak context.", false);
      old.appendMessage({
        role: "toolResult",
        toolCallId: "probe",
        toolName: "read",
        content: [{ type: "text", text: "Hidden teak result." }],
        isError: false,
        timestamp: Date.parse("2026-01-06"),
      });
    },
  });
  const { turn, found } = await lookUp(cake, "teak", "Teak noted.");
  const subjectId = topicOf(found, "Teak cabinet.");
  const read = await run(cake, turn, "memory.read", { subjectId });
  expect(dialogue(received(read))).toEqual(["user: Teak cabinet.", "assistant: Teak noted."]);
  expect(received(read)).not.toMatch(/walnut|notice|context|result/i);
  await finish(read);
  expect((await health(cake, sessionId)).status).toBe("verified");
});

it("preserves repeated utterances, distinct entry links and IDs through append, replay, compaction, rewrite and removal", async () => {
  let path = "";
  const cake = await startCake({
    files: async (folders) => {
      path = saveOldSession(folders, "Drill sizes", [
        "Drill again.",
        "Drilled.",
        "Drill again.",
        "Drilled.",
      ]).getSessionFile()!;
    },
  });
  const original = await readFile(path, "utf8");
  const expected = [
    "user: Drill again.",
    "assistant: Drilled.",
    "user: Drill again.",
    "assistant: Drilled.",
  ];
  const saved = await lookUp(cake, "drill", "Drill again.");
  const subjectId = topicOf(saved.found, "Drill again.");
  const read = await run(cake, saved.turn, "memory.read", { subjectId });
  expect(dialogue(received(read))).toEqual(expected);
  const ids = [...received(read).matchAll(/^(m\d+) /gm)].map((m) => m[1]!);
  expect(new Set(ids).size).toBe(4);
  const refs = new Set<string>();
  let turn = read;
  for (const messageId of ids) {
    turn = await run(cake, turn, "memory.read", { messageId });
    const ref = /ref (cake:\/\/session\/[^,\s]+\?message=[^,\s]+)/.exec(received(turn))?.[1];
    expect(ref).toBeTruthy();
    refs.add(ref!);
  }
  expect(refs.size).toBe(4);
  await finish(turn);
  async function check() {
    const next = await run(cake, await askProjectChat(cake), "memory.read", { subjectId });
    expect(dialogue(received(next)).toSorted()).toEqual(expected.toSorted());
    expect(received(next)).not.toContain("Summary marker");
    expect([...received(next).matchAll(/^(m\d+) /gm)].map((m) => m[1])).toEqual(
      expect.arrayContaining(ids),
    );
    await finish(next);
  }
  await cake.restart(async () => {
    const source = SessionManager.open(path);
    const kept = source.appendMessage({
      role: "user",
      content: "Drill the jamb.",
      timestamp: Date.parse("2026-01-07"),
    });
    source.appendMessage(fixtureAnswer("Jamb ready."));
    source.appendCompaction("Summary marker: Drill again.", kept, 1000);
  });
  expected.push("user: Drill the jamb.", "assistant: Jamb ready.");
  await check();
  await cake.restart();
  await check();
  // A rewrite replaces the native tail. Previously captured unique speech must not disappear.
  await cake.restart(async () => {
    await writeFile(path, original);
    const source = SessionManager.open(path);
    source.appendMessage({
      role: "user",
      content: "Drill the lintel.",
      timestamp: Date.parse("2026-01-08"),
    });
    source.appendMessage(fixtureAnswer("Lintel ready."));
  });
  expected.push("user: Drill the lintel.", "assistant: Lintel ready.");
  await check();
  await cake.restart(() => rm(path));
  await check();
});

it("reports an interrupted source as incomplete, resumes in bounded batches, and does not scan it on idle or reread its prefix", async () => {
  let path = "",
    sessionId = "",
    tail = "";
  const cake = await startCake({
    files: async (folders) => {
      const source = saveOldSession(folders, "Long archive", ["First rivet.", "Rivet logged."]);
      sessionId = source.getSessionId();
      path = source.getSessionFile()!;
      for (let index = 0; index < 512; index++)
        source.appendCustomEntry("unrelated", { index, payload: "x".repeat(8192) });
      source.appendMessage(fixtureAnswer("Final rivet."));
      const all = await readFile(path, "utf8");
      tail = all.slice(-24);
      await writeFile(path, all.slice(0, -24));
    },
  });
  const partial = await lookUp(cake, "rivet", "First rivet.");
  const first = match(partial.found, "First rivet.").messageId;
  expect(first, partial.found).toBeTruthy();
  expect(partial.found).not.toContain("Final rivet.");
  await finish(partial.turn);
  const incomplete = await health(cake, sessionId);
  expect(["unknown", "gap"]).toContain(incomplete.status);
  expect(incomplete.checkpoint).toBeTruthy();
  const size = (await stat(path)).size;
  expect(incomplete.batches).toBeGreaterThan(1);
  expect(incomplete.largestBatchBytes).toBeGreaterThan(0);
  expect(incomplete.largestBatchBytes).toBeLessThan(size);
  await cake.restart(() => appendFile(path, tail));
  const full = await lookUp(cake, "rivet", "Final rivet.");
  expect(full.found).toContain("Final rivet.");
  expect(match(full.found, "First rivet.").messageId).toBe(first);
  const read = await run(cake, full.turn, "memory.read", {
    subjectId: topicOf(full.found, "First rivet."),
  });
  expect(dialogue(received(read))).toEqual([
    "user: First rivet.",
    "assistant: Rivet logged.",
    "assistant: Final rivet.",
  ]);
  await finish(read);
  const complete = await health(cake, sessionId);
  expect(complete.status).toBe("verified");
  expect(complete.checkpoint).not.toEqual(incomplete.checkpoint);
  expect(complete.fingerprint).toBeTruthy();
  expect(complete.bytesRead - incomplete.bytesRead).toBeGreaterThanOrEqual(tail.length);
  expect(complete.bytesRead - incomplete.bytesRead).toBeLessThan(size);
  const idle = await health(cake, sessionId);
  expect(idle.scans).toBeGreaterThan(0);
  expect(idle.scans).toBe(complete.scans);
  expect(idle.bytesRead).toBe(complete.bytesRead);
  await cake.restart();
  const replay = await health(cake, sessionId);
  expect(replay.checkpoint).toBe(complete.checkpoint);
  expect(replay.fingerprint).toBe(complete.fingerprint);
  expect(replay.bytesRead - complete.bytesRead).toBeGreaterThanOrEqual(0);
  expect(replay.bytesRead - complete.bytesRead).toBeLessThan(size);
});

it("detects a same-size rewrite at the same modification time and does not certify missing evidence", async () => {
  let sessionId = "",
    path = "";
  const fixed = Date.parse("2026-01-10") / 1000;
  const cake = await startCake({
    files: async (folders) => {
      const source = saveOldSession(folders, "Paint", ["Chartreuse.", "Color noted."]);
      sessionId = source.getSessionId();
      path = source.getSessionFile()!;
      await utimes(path, fixed, fixed);
    },
  });
  const before = await health(cake, sessionId);
  expect(before.status).toBe("verified");
  expect(before.fingerprint).toBeTruthy();
  await cake.restart(async () => {
    const data = await readFile(path, "utf8");
    await writeFile(path, data.replace("Chartreuse.", "Ultrablue!."));
    await utimes(path, fixed, fixed);
  });
  const changed = await lookUp(cake, "ultrablue", "Ultrablue!.");
  expect(changed.found).toContain("Ultrablue!.");
  await finish(changed.turn);
  const after = await health(cake, sessionId);
  expect(after.fingerprint).not.toEqual(before.fingerprint);
  expect(after.status).toBe("verified");
  await cake.restart(() => rm(path));
  expect(["unknown", "gap"]).toContain((await health(cake, sessionId)).status);
});
