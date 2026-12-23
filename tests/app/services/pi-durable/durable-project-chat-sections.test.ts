import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  Harness,
  MemoryStorage,
  UserEntry,
  createRegistry,
  defineDoc,
  type EntryId,
} from "@earendil-works/pi-durable";
import { createModels } from "@earendil-works/pi-durable-ai";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, it, vi } from "vitest";
import { readProjectChatSections } from "../../../../src/services/pi-durable/durable-project-chat-sections";
import { readDurableOriginalPage } from "../../../../src/services/pi-durable/durable-chat-history";
import { TaskAttributionDoc } from "../../../../src/services/pi-durable/durable-task-attribution";
import { createProjectChatScrollNavigator } from "../../../../src/renderer/lib/project-chat-scroll-navigator";

import { projectChatPassages } from "../../../../src/renderer/lib/transcript-task-sections";
import { groupTranscriptParts } from "../../../../src/utils/chat-transcript-items";

const ctx = BACKGROUND_CONTEXT;
const A = "todo-a";
const B = "todo-b";
const sessionId = "project-chat:fixture";

it("resumes a bounded backfill, reads only index metadata after restart, and overlays corrections", async () => {
  const path = await mkdtemp(join(tmpdir(), "cake-chat-section-index-"));
  const open = async () => {
    const storage = await openNodeSqliteStorage(join(path, "chat.sqlite"));
    const reads = vi.spyOn(storage, "scanEntries");
    const harness = await Harness.open(
      storage,
      { models: createModels(), registry: createRegistry() },
      ctx,
    );
    const chat = await harness.root(ctx);
    return { reads, harness, chat };
  };
  let runtime = await open();
  let closed = false;
  const restart = async () => {
    await runtime.harness.close(ctx);
    closed = true;
    runtime = await open();
    closed = false;
    runtime.reads.mockClear();
  };
  const index = () => readProjectChatSections(runtime.chat, sessionId);
  const append = async (titles: readonly string[], assign: (i: number) => string | null) =>
    runtime.chat.commit(async (tx) => {
      const doc = await tx.doc(TaskAttributionDoc, runtime.chat.id);
      const ids: EntryId[] = [];
      for (const [i, title] of titles.entries()) {
        const entry = await tx.appendEntry(UserEntry, runtime.chat.id, {
          model: [
            { role: "user", content: title + "\n" + "original body ".repeat(50), timestamp: i },
          ],
        });
        ids.push(entry.id);
        doc.inputs[String(entry.id)] = { pending: false, todoId: assign(i), topicTitle: title };
      }
      return ids;
    }, ctx);
  try {
    const titles = Array.from({ length: 510 }, (_, i) => `Topic ${i + 1}`);
    const ids = await append(titles, (i) => (i % 2 ? B : A));
    runtime.reads.mockClear();
    expect(await index()).toEqual({});
    expect(runtime.reads.mock.calls.map((call) => call[1])).toEqual([120]);
    await restart();
    expect(await index()).toEqual({});
    const resumedFrom = runtime.reads.mock.calls.find(([, limit]) => limit === 120)?.[0].minEntryId;
    expect(resumedFrom).toBeGreaterThan(ids[100]!);
    expect(resumedFrom).toBeLessThan(ids[130]!);
    await index();
    await index();
    const initial = (await index()).facts!;
    expect(initial).toHaveLength(510);
    expect(initial.slice(0, 3).map(({ anchor, todoId, title }) => [anchor, todoId, title])).toEqual(
      [
        [`entry-${ids[0]}-text`, A, "Topic 1"],
        [`entry-${ids[1]}-text`, B, "Topic 2"],
        [`entry-${ids[2]}-text`, A, "Topic 3"],
      ],
    );
    expect(JSON.stringify(initial)).not.toContain("original body");
    await restart();
    const cold = (await index()).facts!;
    expect(cold).toEqual(initial);
    // The SDK initializes its cached latest ID with one recent record, not a history scan.
    expect(runtime.reads.mock.calls.map(([, limit]) => limit)).toEqual([1]);
    const firstBatch = cold.filter((fact) => fact.cursor === cold[0]!.cursor);
    const boundary = firstBatch.at(-1)!;
    const next = cold[firstBatch.length]!;
    expect(boundary.cursor).toBe(`around:${boundary.inputId}`);
    expect(next.cursor).not.toBe(boundary.cursor);
    const window = (cursor: string) =>
      readDurableOriginalPage(
        runtime.chat,
        cursor,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
      );
    runtime.reads.mockClear();
    const page = await window(boundary.cursor);
    expect(page.parts.map((part) => part.id)).toEqual(
      expect.arrayContaining([boundary.anchor, next.anchor]),
    );
    expect(page.parts.length).toBeLessThanOrEqual(200);
    expect(page.parts.some((part) => part.id === cold.at(-1)!.anchor)).toBe(false);
    expect(runtime.reads.mock.calls.map(([query, limit]) => [query.order, limit])).toEqual([
      ["ascending", 65],
      [undefined, 200],
    ]);
    const newer = await window(page.newerCursor!);
    const last = page.parts.at(-1)!.id;
    const overlap = newer.parts.findIndex((part) => part.id === last);
    expect(overlap).toBeGreaterThanOrEqual(0);
    const newerStart = cold[firstBatch.length + 64]!;
    expect(newer.parts[overlap + 1]?.id).toBe(newerStart.anchor);
    expect(newer.parts.length).toBeLessThanOrEqual(200);

    runtime.reads.mockClear();
    await runtime.chat.commit(async (tx) => {
      const doc = await tx.doc(TaskAttributionDoc, runtime.chat.id);
      doc.inputs[String(ids[1]!)]!.todoId = A;
    }, ctx);
    const corrected = (await index()).facts!;
    expect(
      createProjectChatScrollNavigator(corrected, new Map())
        .marks.slice(0, 2)
        .map((mark) => mark.anchor),
    ).toEqual([initial[0]!.anchor, initial[3]!.anchor]);
    expect(runtime.reads).not.toHaveBeenCalled();
    const [newInput] = await append(["Live topic"], () => null);
    const updated = (await index()).facts!;
    expect(updated.at(-1)).toMatchObject({
      anchor: `entry-${newInput}-text`,
      title: "Live topic",
      newTopic: true,
    });
    expect(runtime.reads.mock.calls).toHaveLength(1);
    expect(runtime.reads.mock.calls[0]?.[0].minEntryId).toBeGreaterThan(ids.at(-1)!);
    expect(runtime.reads.mock.calls[0]?.[0].minEntryId).toBeLessThanOrEqual(newInput!);

    // An indexed jump at the real end must not offer a newer page of metadata.
    await runtime.chat.commit(async (tx) => {
      for (let i = 0; i < 130; i++)
        await tx.appendEntry(runtime.chat.id, { kind: "fixture.non-transcript", data: null });
    }, ctx);
    const end = await window(`around:${ids.at(-1)}`);
    expect(end.parts.at(-1)?.id).toBe(`entry-${newInput}-text`);
    expect(end.newerCursor).toBeUndefined();

    const [afterMetadata] = await append(["After metadata"], () => null);
    const continuation = await window(`newer:${newInput}`);
    expect(continuation.parts.at(-1)?.id).toBe(`entry-${afterMetadata}-text`);
    expect(continuation.newerCursor).toBeUndefined();
  } finally {
    if (!closed) await runtime.harness.close(ctx);
    await rm(path, { recursive: true, force: true });
  }
});

it("rebuilds an index that saved message text, and dates history nobody titled", async () => {
  const harness = await Harness.open(
    new MemoryStorage(),
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  try {
    const chat = await harness.root(ctx);
    const text = "Can you look into why the release notes went out twice last week";
    const add = (heading: string | undefined, minute: number) =>
      chat.commit(async (tx) => {
        const timestamp = new Date(2026, 10, 3, 9, minute).getTime();
        const { id } = await tx.appendEntry(UserEntry, chat.id, {
          model: [{ role: "user", content: text, timestamp }],
        });
        if (heading !== undefined)
          (await tx.doc(TaskAttributionDoc, chat.id)).inputs[String(id)] = {
            pending: false,
            todoId: null,
            topicTitle: heading,
          };
        return id;
      }, ctx);
    const first = await add(undefined, 0);
    await add("Duplicate release notes", 5);
    // Older versions could save the message itself, cut short, as its heading.
    await add("Can you look into why the release notes went out…", 10);
    const old = defineDoc<{
      through: number;
      discussion: boolean;
      pages: { cursor: string; facts: string }[];
    }>({
      kind: "cake.project-chat-sections",
      version: 1,
      scope: "conversation",
      history: "latest",
      fork: "initial",
      checkpointWhen: () => false,
      initial: () => ({ through: 0, discussion: false, pages: [] }),
    });
    await chat.commit(async (tx) => {
      const index = await tx.doc(old, chat.id);
      index.through = first;
      index.discussion = true;
      index.pages.push({
        cursor: String(first),
        facts: JSON.stringify([
          { anchor: `entry-${first}-text`, title: text, kind: "human", inputId: String(first) },
        ]),
      });
    }, ctx);
    let index = await readProjectChatSections(chat, sessionId);
    while (!index.facts) index = await readProjectChatSections(chat, sessionId);
    const headings = [
      "Untitled · Nov 3, 9:00 AM",
      "Duplicate release notes",
      "Untitled · Nov 3, 9:10 AM",
    ];
    expect(
      createProjectChatScrollNavigator(index.facts, new Map()).marks.map(({ title }) => title),
    ).toEqual(headings);
    expect(JSON.stringify(index)).not.toContain("release notes went out");
    const { parts } = await readDurableOriginalPage(
      chat,
      undefined,
      undefined,
      undefined,
      undefined,
      (await harness.snapshot(TaskAttributionDoc, chat.id, ctx))?.inputs,
      undefined,
      undefined,
      true,
    );
    const items = groupTranscriptParts(parts);
    expect(
      projectChatPassages(items, false).flatMap(({ start, title }) => (start ? [title] : [])),
    ).toEqual(headings);
  } finally {
    await harness.close(ctx);
  }
});
