import { appendFile, readFile, rm, utimes, writeFile } from "node:fs/promises";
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

// Wait for affirmative evidence, not just a running app or a completed tool call.
async function health(cake: RunningCake, sessionId: string, states = ["verified"]) {
  let turn = await askProjectChat(cake);
  const deadline = Date.now() + 5000;
  for (;;) {
    turn = await run(cake, turn, "memory.health", { sessionId });
    const result = received(turn);
    expect(result).toMatch(/^\s*\{/);
    const report = JSON.parse(result) as {
      status: string;
      checkpoint: string;
      fingerprint: string;
    };
    if (states.includes(report.status) || Date.now() >= deadline) {
      expect(states, result).toContain(report.status);
      await finish(turn);
      return report;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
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
  const { turn, found } = await lookUp(cake, "teak", ["Teak cabinet.", "Teak noted."]);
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
  const source = SessionManager.open(path);
  const sessionId = source.getSessionId();
  const entries = source
    .getEntries()
    .filter((entry) => entry.type === "message")
    .map((entry) => entry.id);
  expect(entries).toHaveLength(expected.length);
  const ids: string[] = [];
  async function check() {
    const next = await run(cake, await askProjectChat(cake), "memory.read", { subjectId });
    expect(dialogue(received(next))).toEqual(expected);
    expect(received(next)).not.toContain("Summary marker");
    const current = [...received(next).matchAll(/^(m\d+) /gm)].map((m) => m[1]!);
    expect(current).toHaveLength(entries.length);
    expect(new Set(current).size).toBe(entries.length);
    expect(current.slice(0, ids.length)).toEqual(ids);
    ids.push(...current.slice(ids.length));
    expect(ids.slice(0, 4)).toContain(match(saved.found, "Drill again.").messageId);
    let detail = next;
    for (const [index, messageId] of ids.entries()) {
      detail = await run(cake, detail, "memory.read", { messageId });
      expect(dialogue(received(detail))).toEqual([expected[index]]);
      expect(received(detail)).toContain(
        `cake://session/${sessionId.slice(-8)}?message=${entries[index]}`,
      );
    }
    await finish(detail);
  }
  await finish(saved.turn);
  await health(cake, sessionId);
  await check();
  await cake.restart(async () => {
    const source = SessionManager.open(path);
    const kept = source.appendMessage({
      role: "user",
      content: "Drill the jamb.",
      timestamp: Date.parse("2026-01-07"),
    });
    entries.push(
      kept,
      source.appendMessage({
        ...fixtureAnswer("Jamb ready."),
        timestamp: Date.parse("2026-01-07T00:01Z"),
      }),
    );
    source.appendCompaction("Summary marker: Drill again.", kept, 1000);
  });
  expected.push("user: Drill the jamb.", "assistant: Jamb ready.");
  const appended = await health(cake, sessionId);
  expect(appended.checkpoint).toBeTruthy();
  expect(appended.fingerprint).toBeTruthy();
  await check();
  await cake.restart();
  const replay = await health(cake, sessionId);
  expect(replay.checkpoint).toBe(appended.checkpoint);
  expect(replay.fingerprint).toBe(appended.fingerprint);
  await check();
  // A rewrite replaces the native tail. Previously captured unique speech must not disappear.
  await cake.restart(async () => {
    await writeFile(path, original);
    const source = SessionManager.open(path);
    const lintel = source.appendMessage({
      role: "user",
      content: "Drill the lintel.",
      timestamp: Date.parse("2026-01-08"),
    });
    entries.push(
      lintel,
      source.appendMessage({
        ...fixtureAnswer("Lintel ready."),
        timestamp: Date.parse("2026-01-08T00:01Z"),
      }),
    );
  });
  expected.push("user: Drill the lintel.", "assistant: Lintel ready.");
  await health(cake, sessionId);
  await check();
  await cake.restart(() => rm(path));
  await health(cake, sessionId, ["gap", "unknown"]);
  await check();
});

it("reports a partial native entry as incomplete and resumes after its tail arrives", async () => {
  let path = "",
    sessionId = "",
    tail = "";
  const cake = await startCake({
    files: async (folders) => {
      const source = saveOldSession(folders, "Long archive", ["First rivet.", "Rivet logged."]);
      sessionId = source.getSessionId();
      path = source.getSessionFile()!;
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
  const incomplete = await health(cake, sessionId, ["gap", "unknown"]);
  expect(["unknown", "gap"]).toContain(incomplete.status);
  expect(incomplete.checkpoint).toBeTruthy();
  await cake.restart(() => appendFile(path, tail));
  const full = await lookUp(cake, "rivet", ["First rivet.", "Final rivet."]);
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
  await health(cake, sessionId, ["unknown", "gap"]);
});
