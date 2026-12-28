import { describe, expect, it } from "vitest";
import {
  jsonObjectSchema,
  type JsonObject,
} from "../../../src/contracts/serialization/json-contract";
import type { ProjectTodo, ProjectTodoUpdate } from "../../../src/contracts/projects/project-todos";
import { createProjectTodoOperations } from "../../../src/domain/projects/project-todo-operations";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { fullProjectTodos } from "../helpers/projectTodoHarness";

const context = { signal: new AbortController().signal, toolCallId: "view", runtime: {} };
const session = "11111111-1111-4111-8111-000000000001";
const other = "11111111-1111-4111-8111-000000000002";
const handleId = "11111111-1111-4111-8111-000000000003";
const id = "00000000-0000-4000-8000-000000000001";

/** The result as each reader gets it: the agent's text, and what programs get. */
async function invoke(registry: CakeOperationRegistry, command: string, input: JsonObject) {
  const { text, json } = await registry.invoke({ command, input }, context);
  return { text, json };
}
async function read(command: string, input: JsonObject, result: JsonObject) {
  const registry = new CakeOperationRegistry([
    {
      command,
      topic: "sessions",
      summary: "Fixture",
      inputSchema: jsonObjectSchema,
      examples: [],
      result: "Fixture",
      execute: async () => result,
    },
  ]);
  const { text, json } = await invoke(registry, command, input);
  expect(json).toEqual(result);
  return JSON.parse(text);
}

describe("session results", () => {
  const created = {
    ok: true,
    command: "sessions.create",
    workspacePath: "/worktrees/fix",
    sessionId: session,
    deepLink: `cake://session/${session}`,
    title: "Fix it",
    status: "started",
    managedWorktree: {
      projectPath: "/project",
      worktreePath: "/worktrees/fix",
      branch: "agent/fix",
      baseBranch: "main",
      baseCommit: "abc",
      state: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    landingHold: "agent-review",
    todoId: id,
    todo: { id, title: "Fixes", isNew: false },
  };

  it("says what was started without repeating the call", async () => {
    expect(await read("sessions.create", { name: "Fix it" }, created)).toEqual({
      workspacePath: "/worktrees/fix",
      sessionId: session,
      status: "started",
      managedWorktree: { branch: "agent/fix", baseBranch: "main" },
      landingHold: "agent-review",
      todo: { id, title: "Fixes", isNew: false },
    });
  });

  it("keeps what differs from the call, and an unfamiliar warning", async () => {
    const { todo: _, ...withoutTodo } = created;
    expect(
      await read(
        "sessions.create",
        { name: "Another title" },
        { ...withoutTodo, warning: "Setup is still running" },
      ),
    ).toMatchObject({ title: "Fix it", todoId: id, warning: "Setup is still running" });
  });

  const sent = {
    ok: true,
    command: "sessions.send",
    target: { workspacePath: "/project", sessionId: session },
    targetTitle: "Fix it",
    messageId: other,
    threadId: handleId,
    messageNumber: 1,
    delivery: "queue",
    expectsResponse: true,
    resultDelivery: "reply",
    recipientContext: { usedTokens: 100, windowTokens: 1_000 },
    queue: { lane: "follow-up", position: 2, length: 3 },
    status: "queued",
    transcriptDelivery: "unverified",
    execution: "unverified",
  };

  it("says what became of a message, and that delivery is unverified", async () => {
    expect(await read("sessions.send", { sessionId: session }, sent)).toEqual({
      target: { sessionId: session },
      targetTitle: "Fix it",
      threadId: handleId,
      delivery: "queue",
      resultDelivery: "reply",
      queue: { lane: "follow-up", position: 2, length: 3 },
      status: "queued",
      transcriptDelivery: "unverified",
    });
  });

  it("counts messages in a limited exchange, and says so if no answer is owed", async () => {
    const { resultDelivery: _, ...report } = sent;
    expect(
      await read("sessions.reply", {}, { ...report, maxMessages: 4, expectsResponse: false }),
    ).toMatchObject({ messageNumber: 1, maxMessages: 4, expectsResponse: false });
  });

  it.each(["sessions.create", "sessions.send", "sessions.info", "subagents.start"])(
    "leaves an error of %s as it is",
    async (command) => {
      const error = { ok: false, command, error: "Unknown session", task: "x", deepLink: "y" };
      expect(await read(command, { task: "x" }, error)).toEqual(error);
    },
  );

  it("shows a session's state once, and its integration ID only if nothing else has it", async () => {
    const info = {
      ok: true,
      command: "sessions.info",
      session: {
        sessionId: session,
        title: "Fix it",
        deepLink: `cake://session/${session}`,
        contextMetadata: { estimatedTokens: 5, cacheObservation: { provider: "anthropic" } },
        nativeId: other,
        transcriptFile: `/transcripts/${other}.jsonl`,
        workspacePath: "/project",
        resolved: true,
        lifecycle: "resolved",
        outcome: "completed",
      },
      status: "idle",
    };
    expect(await read("sessions.info", { sessionId: session }, info)).toEqual({
      session: {
        sessionId: session,
        title: "Fix it",
        contextMetadata: { estimatedTokens: 5 },
        transcriptFile: `/transcripts/${other}.jsonl`,
        workspacePath: "/project",
        lifecycle: "resolved",
        outcome: "completed",
      },
      status: "idle",
    });
    const { transcriptFile: _, ...remote } = info.session;
    expect(
      await read("sessions.info", { sessionId: session }, { ...info, session: remote }),
    ).toMatchObject({ session: { nativeId: other } });
  });
});

it("does not repeat a worker's task, unless the call spelled it another way", async () => {
  const started = { handleId, task: "Inspect it", status: "queued" };
  const receipt = { handleId, status: "queued" };
  expect(await read("subagents.start", { task: "Inspect it" }, started)).toEqual(receipt);
  // The interface labels the worker by `task` in the call or in the result.
  expect(await read("subagents.start", { prompt: "Inspect it" }, started)).toEqual(started);
  expect(await read("subagents.follow-up", { handleId, text: "And this" }, started)).toEqual(
    receipt,
  );
});

it("shows a message's link and paging, and leaves out what it does not have", async () => {
  const ref = `cake://session/${session}?message=entry`;
  const message = { ref, link: ref, role: "assistant", active: false };
  const page = { text: "Part", totalChars: 9, offset: 0, nextOffset: 4, truncated: true };
  expect(
    await read(
      "messages.read",
      { ref },
      { message: { ...message, parentId: null, inputRefs: [], hasImages: false }, ...page },
    ),
  ).toEqual({ message: { ref, role: "assistant", active: false }, ...page });
  expect(
    await read("messages.read", { ref }, { message: { ...message, hasImages: true }, ...page }),
  ).toMatchObject({ message: { hasImages: true } });
});

it("gives agents JSON without indentation", async () => {
  const registry = new CakeOperationRegistry([
    {
      command: "sessions.other",
      topic: "sessions",
      summary: "Fixture",
      inputSchema: jsonObjectSchema,
      examples: [],
      result: "Fixture",
      execute: async () => ({ kept: { empty: [], no: false } }),
    },
  ]);
  expect((await invoke(registry, "sessions.other", {})).text).toBe(
    '{"kept":{"empty":[],"no":false}}',
  );
});

describe("to-do results", () => {
  const base: ProjectTodo = { ...fullProjectTodos().items[1]!, revision: 3 };
  const link = { kind: "session" as const, sessionId: session, title: "Fix it" };
  const source = { kind: "source" as const, ref: "https://example.com/pr/1", title: "PR" };

  function setup(item: ProjectTodo, sessions = [{ sessionId: session, resolved: false }]) {
    const updates: ProjectTodoUpdate[] = [];
    const registry = new CakeOperationRegistry(
      createProjectTodoOperations({
        select: async (input) => input,
        list: async (input) => {
          const row = {
            id: item.id,
            title: item.title,
            state: item.state,
            revision: item.revision,
            needsAttention: Boolean(item.needsAttention),
            ...(item.attentionReason ? { attentionReason: item.attentionReason } : null),
            ...(item.heldOpen ? { heldOpen: true } : null),
          };
          const quiet = { ...row, id: other, needsAttention: false };
          return {
            items: [
              input.view === "reconciliation" ? { ...row, sessions } : row,
              {
                id: quiet.id,
                title: "Tab\there",
                state: "done",
                revision: 0,
                needsAttention: false,
              },
            ],
            total: 9,
            offset: 0,
            nextOffset: 2,
          };
        },
        read: async (ids) => ids.map((id) => ({ id, todo: { ...item, sessions } })),
        create: async () => item,
        update: async (input) => {
          updates.push(input);
          return item;
        },
        updateMany: async (inputs) => {
          updates.push(...inputs);
          return inputs.map(() => item);
        },
      }),
    );
    return {
      updates,
      run: (command: string, input: JsonObject) => invoke(registry, command, input),
    };
  }

  it("lists each session once, and accepts that list back", async () => {
    const { run, updates } = setup({
      ...base,
      createdAt: "2026-01-01T00:00:00.000Z",
      attentionSequence: 4,
      associations: [link, source],
    });
    const { text, json } = await run("todos.read", { id });
    const shown = JSON.parse(text);
    expect(shown).toEqual({
      id,
      title: base.title,
      description: base.description,
      state: "open",
      revision: 3,
      associations: [{ ...link, resolved: false }, source],
    });
    expect(json).toMatchObject({ sessions: [{ sessionId: session, resolved: false }] });
    expect(JSON.parse((await run("todos.read", { id, detail: true })).text)).toEqual(json);

    const edit = { id, expectedRevision: 3, associations: shown.associations };
    await run("todos.update", edit);
    await run("todos.update-many", { updates: [edit] });
    expect(updates.map(({ associations }) => associations)).toEqual([
      [link, source],
      [link, source],
    ]);
  });

  it("keeps an unknown resolution, and a session that no link names", async () => {
    const { run } = setup({ ...base, associations: [link] }, [
      { sessionId: session, resolved: null as never },
      { sessionId: other, resolved: true },
    ]);
    expect(JSON.parse((await run("todos.read", { id })).text)).toMatchObject({
      associations: [{ ...link, resolved: null }],
      sessions: [{ sessionId: other, resolved: true }],
    });
  });

  it("names the fields of several to-dos once, and leaves out the ones that none has", async () => {
    const plain = { ...base, id: other, title: "Tab\there", description: "", associations: [] };
    const registry = new CakeOperationRegistry(
      createProjectTodoOperations({
        select: async (input) => input,
        list: async () => ({ items: [], total: 0, offset: 0, nextOffset: null }),
        read: async () => [
          { id: other, todo: { ...plain, createdAt: "2026-01-01T00:00:00.000Z", sessions: [] } },
          { id: "ffffffff", error: "Unknown to-do reference: ffffffff" },
          {
            id,
            todo: {
              ...base,
              remainingWork: "Ship it",
              associations: [link],
              sessions: [{ sessionId: session, resolved: false }],
            },
          },
        ],
        create: async () => base,
        update: async () => base,
        updateMany: async () => [],
      }),
    );
    const ids = [other, "ffffffff", id];
    const { text, json } = await invoke(registry, "todos.read", { ids });
    expect(text).toBe(
      [
        "3 IDs",
        "id\trevision\tstate\ttitle\tdescription\tassociations\tremainingWork",
        `${other}\t3\topen\t"Tab\\there"\t-\t-\t-`,
        `${id}\t3\topen\t${base.title}\t${base.description}\t${JSON.stringify([{ ...link, resolved: false }])}\tShip it`,
        "Not read:",
        "id\terror",
        "ffffffff\tUnknown to-do reference: ffffffff",
      ].join("\n"),
    );
    expect(json).toMatchObject({
      items: [{ id: other }, { id, deepLink: `cake://todo/${id}` }],
      failed: [{ id: "ffffffff" }],
      total: 3,
      offset: 0,
      nextOffset: null,
    });
    const detailed = await invoke(registry, "todos.read", { ids, detail: true });
    expect(detailed.text).toContain("createdAt");
    expect(detailed.json).toEqual(json);
  });

  const asked = { attentionReason: "Review it", attentionRequestId: "request-1" };

  it("tells an answered request from an open one", async () => {
    const answered = setup({ ...base, ...asked, needsAttention: false });
    expect(JSON.parse((await answered.run("todos.read", { id })).text)).toMatchObject({
      needsAttention: false,
      ...asked,
    });
    expect((await answered.run("todos.list", {})).text).toBe(
      [
        "9 to-dos; next=2",
        "id\trevision\tstate\ttitle\tneedsAttention\tattentionReason",
        `${id}\t3\topen\tTask 1\t0\tReview it`,
        `${other}\t0\tdone\t"Tab\\there"\t-\t-`,
      ].join("\n"),
    );
    const open = setup({ ...base, ...asked, needsAttention: true });
    expect((await open.run("todos.list", {})).text).toContain("Task 1\t1\tReview it");
  });

  it("lists a to-do that was reopened by hand", async () => {
    const { run } = setup({ ...base, heldOpen: true });
    for (const view of ["summary", "reconciliation"] as const) {
      const { text, json } = await run("todos.list", view === "summary" ? {} : { view });
      expect(text).toContain("\theldOpen");
      expect(json).toMatchObject({ items: [{ id, heldOpen: true }, { id: other }] });
    }
  });

  it("lists sessions for reconciliation, and no empty columns", async () => {
    const { run } = setup(base);
    expect((await run("todos.list", {})).text).toContain("\nid\trevision\tstate\ttitle\n");
    expect((await run("todos.list", { view: "reconciliation" })).text).toContain(
      `Task 1\t${session}=unresolved`,
    );
  });

  it("confirms a save with the new revision and only unexpected changes", async () => {
    const edit = { id, expectedRevision: 2 };
    const text = async (item: ProjectTodo, input: JsonObject) =>
      JSON.parse((await setup(item).run("todos.update", { ...edit, ...input })).text);
    const saved = { committed: true, revision: 3 };
    expect(await text(base, { title: "New" })).toEqual(saved);
    expect(await text({ ...base, ...asked, needsAttention: false }, { title: "New" })).toEqual(
      saved,
    );
    expect(
      await text(
        { ...base, ...asked, needsAttention: true },
        { needsAttention: true, ...asked, attentionReason: "Look at it" },
      ),
    ).toEqual({ ...saved, needsAttention: true, attentionReason: "Review it" });
    // The user already answered this request, so asking again did not reopen it.
    expect(
      await text({ ...base, ...asked, needsAttention: false }, { needsAttention: true, ...asked }),
    ).toEqual({
      ...saved,
      needsAttention: false,
      note: expect.stringContaining('request "request-1" was already dismissed'),
    });
    expect(
      await text(
        { ...base, state: "done", completion: { revision: 2, by: "user" } },
        { state: "done" },
      ),
    ).toEqual({ ...saved, note: "Already done (marked done by the user); nothing changed." });
  });

  it("returns a new to-do's ID, and fails visibly", async () => {
    const created = { title: "New", description: "" };
    expect(JSON.parse((await setup(base).run("todos.create", created)).text)).toEqual({
      id,
      revision: 3,
      committed: true,
    });
    const stale = new CakeOperationRegistry(
      createProjectTodoOperations({
        select: async (input) => input,
        list: async () => ({ items: [], total: 0, offset: 0, nextOffset: null }),
        read: async () => [],
        create: async () => base,
        update: async () => {
          throw new Error("Revision conflict: current revision is 5");
        },
        updateMany: async () => [],
      }),
    );
    await expect(
      invoke(stale, "todos.update", { id, expectedRevision: 2, title: "New" }),
    ).rejects.toThrow("current revision is 5");
  });
});
