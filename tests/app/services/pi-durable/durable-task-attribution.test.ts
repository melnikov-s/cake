import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { createDurableSideChats } from "../../../../src/services/pi-durable/durable-side-chats";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatConversationId,
} from "../../../../src/contracts/cake-chats/cake-chat-identity";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import {
  createRegistry,
  defineExtension,
  defineTool,
  MemoryStorage,
  LiveDoc,
  InboxDoc,
  UserEntry,
  AssistantEntry,
  ResetEntry,
  type ConversationId,
} from "@earendil-works/pi-durable";
import { Type } from "typebox";
import {
  createAssistantMessageEventStream,
  type Context,
  type AssistantMessage,
} from "@earendil-works/pi-durable-ai";
import { afterEach, expect, it, vi } from "vitest";
import { openDurableChatEngine } from "../../../../src/services/pi-durable/durable-chat-engine";
import {
  prepareTaskAttribution,
  convertProjectChatTopic,
  TaskAttributionDoc,
  prepareProjectWork,
  TASK_ATTRIBUTION_INSTRUCTIONS,
} from "../../../../src/services/pi-durable/durable-task-attribution";
import { taskAttributionOperations } from "../../../../src/services/pi-durable/durable-task-attribution-operations";
import { projectChatTopicPromotion } from "../../../../src/services/pi-durable/durable-topic-promotion";
import { durableAssistantEntryId } from "../../../../src/services/pi-durable/durable-operation-context";
import { readProjectChatSections } from "../../../../src/services/pi-durable/durable-project-chat-sections";
import { groupTranscriptParts } from "../../../../src/utils/chat-transcript-items";
import { projectChatPassages } from "../../../../src/renderer/lib/transcript-task-sections";
import { createProjectChatScrollNavigator } from "../../../../src/renderer/lib/project-chat-scroll-navigator";
import { CakeOperationRegistry } from "../../../../src/services/agent/runtime/cake-operation-registry";
import {
  durableInputText,
  durableInputPresentation,
  updateDurableInputText,
  markDurableInputSteering,
} from "../../../../src/services/pi-durable/durable-input-presentation";
import {
  previousDurableTaskContext,
  submittedTaskContext,
  assertTaskCreationAllowed,
} from "../../../../src/services/pi-durable/durable-task-context";
import {
  readDurableActiveTools,
  readDurableOriginalPage,
  readTaskRanges,
} from "../../../../src/services/pi-durable/durable-chat-history";
import { todoMessageMatches } from "../../../../src/renderer/lib/todo-message-matches";
import type { ProjectTodo } from "../../../../src/contracts/projects/project-todos";
import {
  messageReference,
  parseSessionLink,
} from "../../../../src/contracts/conversations/message-reference";
import type { AttachTodoResponse } from "../../../../src/services/pi-durable/durable-todo-responses";
import { partsFromMessage } from "../../../../src/services/pi/runtime/message-projection";
import { textFromContent } from "../../../../src/services/pi/runtime/tool-projection";
import { durableAnswer, durableModel, durableModels } from "../../../fixtures/durable-chat";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const context = BACKGROUND_CONTEXT;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const todo = (id: string): ProjectTodo => ({
  id,
  title: id === A ? "Startup investigation" : "Improve navigation",
  description: "Current work",
  status: "Investigating",
  state: "open",
  revision: 0,
  associations: [],
});
const turnIds = (request: Context) =>
  request.messages
    .flatMap((message) => (message.role === "user" ? [textFromContent(message.content)] : []))
    .flatMap((text) => [...text.matchAll(/<cake-turn id="([^"]+)"\/>/g)].map((match) => match[1]));
const metadata = (turnId: string, todoId: string | null) =>
  `<cake-todo>${JSON.stringify({ turnId, todoId })}</cake-todo>`;

async function fixture(
  database?: string,
  attach?: AttachTodoResponse,
  projectWork?: "create" | "automatic" | "reuse" | "lookup" | "fork" | "promotion",
) {
  let decision: string | null | undefined = A;
  let response: ((request: Context, index: number) => AssistantMessage) | undefined;
  let items = [todo(A), todo(B)];
  let contextLimit = 300_000;
  let beforeTool: (() => Promise<void>) | undefined;
  const f = durableModels(
    (request, index) =>
      response?.(request, index) ??
      durableAnswer(
        (decision === undefined ? "" : metadata(turnIds(request).at(-1)!, decision)) +
          "Normal streamed answer",
      ),
  );
  const classify = vi.spyOn(f.models, "completeSimple");
  const launches: Record<string, unknown>[] = [];
  const registry = createRegistry();
  const tool = defineTool({
    name: "create_task",
    description: "Create task",
    parameters: Type.Object({}),
    replay: "safe",
    execute: async () => {
      await beforeTool?.();
      if (projectWork) {
        const command =
          projectWork === "create"
            ? "todos.create"
            : projectWork === "fork"
              ? "sessions.fork"
              : "sessions.create";
        const work = await prepareProjectWork(
          engine.root,
          engine.harness,
          engine.storage,
          () => items,
          command,
        );
        if (work && projectWork === "fork") {
          launches.push(
            work.launchInput({ name: "Startup" }),
            work.launchInput({ name: "Review", resultDelivery: "notification" }),
          );
        }
        if (projectWork === "create") {
          items.push(todo(B));
          await work?.bind({ id: B, committed: true });
        } else if (projectWork === "automatic") {
          items.push({
            ...todo(B),
            associations: [{ kind: "session", sessionId: "new", title: "Build" }],
          });
          await work?.bind({ sessionId: "new" });
        } else if (projectWork === "reuse") await work?.bind({ todoId: A, sessionId: "existing" });
      } else items.push(todo(B));
      return { output: [{ type: "text", text: JSON.stringify(todo(B)) }] };
    },
  });
  const createPromotion = vi.fn(async (title: string, turnId: string) => {
    items = [...items, { ...todo(turnId), title }];
    return turnId;
  });
  const promotionResults: unknown[] = [];
  const promotion = new CakeOperationRegistry([
    projectChatTopicPromotion({
      conversation: () => engine.root,
      todos: () => items,
      create: createPromotion,
    }),
  ]);
  const promote = defineTool({
    name: "promote_topic",
    description: "Promote topic",
    parameters: Type.Object({
      turnId: Type.String(),
      target: Type.Object({}, { additionalProperties: true }),
    }),
    replay: "unsafe",
    executionMode: "sequential",
    async execute(input, api, caller) {
      try {
        const result = await promotion.invoke(
          { command: "todos.promote-topic", input },
          {
            signal: caller.abortSignal ?? new AbortController().signal,
            toolCallId: api.callId,
            runtime: { assistantEntryId: await durableAssistantEntryId(api, caller) },
          },
        );
        promotionResults.push(result.json);
        return { output: result.content };
      } catch (error) {
        promotionResults.push(String(error));
        throw error;
      }
    },
  });
  const tools = projectWork === "promotion" ? [tool, promote] : [tool];
  registry.install(defineExtension({ name: "test", tools }));
  const engine = await openDurableChatEngine({
    storage: database ? await openNodeSqliteStorage(database) : new MemoryStorage(),
    models: f.models,
    registry,
    agent: {
      model: { provider: "fixture", modelId: "fixture" },
      tools,
      instructions: TASK_ATTRIBUTION_INSTRUCTIONS,
    },
    topics: { existing: false, handoff: async () => undefined },
    contextLimitTokens: () => contextLimit,
    todos: () => items,
    projectChat: !!projectWork,
    ...(attach ? { todoResponses: { sessionId: CAKE_CHAT_SESSION_ID, attach } } : null),
    onChanged: vi.fn(),
    onReport: vi.fn(),
  });
  let closed = false;
  const close = async () => {
    if (!closed) {
      closed = true;
      await engine.close();
    }
  };
  cleanup.push(close);
  const submit = async (
    text: string,
    conversation = engine.root,
    delivery: "steer" | "followUp" = "followUp",
    selectedTodoId?: string | null,
  ) => {
    const inbox = (await engine.harness.snapshot(InboxDoc, conversation.id, context))?.items ?? [];
    const taskContext =
      selectedTodoId !== undefined
        ? submittedTaskContext(selectedTodoId, items)
        : await previousDurableTaskContext(conversation, inbox, items);
    return conversation.submit(
      {
        type: "input",
        content: durableInputText(
          text,
          [],
          false,
          false,
          undefined,
          undefined,
          selectedTodoId === undefined
            ? undefined
            : { _tag: "UserWithReminders", text, userText: text, notices: [], selectedTodoId },
          undefined,
          false,
          selectedTodoId === null ? undefined : conversation.id,
          taskContext,
        ),
        whenBusy: delivery,
      },
      context,
    );
  };
  const openDiscussion = (
    tag: "AttentionItem" | "RecommendedTodo",
    todoId: string,
    legacy = false,
  ) =>
    engine.root.submit(
      {
        type: "input",
        content: durableInputText(
          "Discuss the selected task",
          [],
          false,
          false,
          undefined,
          undefined,
          { _tag: tag, todoId, title: todo(todoId).title },
          undefined,
          false,
          undefined,
          legacy ? undefined : { todoId, first: true },
        ),
        whenBusy: "followUp",
      },
      context,
    );
  const openAttention = (todoId: string) => openDiscussion("AttentionItem", todoId);
  const send = async (text: string, conversation = engine.root) => {
    const s = await submit(text, conversation);
    const result = await s.wait(context);
    if (result.status !== "done" || result.type !== "input")
      throw new Error("Main response failed");
    return result;
  };
  const doc = (conversation = engine.root) =>
    engine.harness.snapshot(TaskAttributionDoc, conversation.id, context);
  const page = async (conversation = engine.root) =>
    readDurableOriginalPage(
      conversation,
      undefined,
      undefined,
      undefined,
      undefined,
      (await doc(conversation))?.inputs,
      undefined,
      undefined,
      projectWork === "promotion",
    );
  const hold = () => {
    const stream = createAssistantMessageEventStream();
    let ready!: (request: Context) => void;
    const started = new Promise<Context>((resolve) => {
      ready = resolve;
    });
    vi.mocked(f.models.streamSimple).mockImplementationOnce((_model, request) => {
      f.requests.push(structuredClone(request));
      ready(request);
      return stream;
    });
    return {
      started,
      stream,
      finish: (request: Context, id: string | null = A) => {
        const message = durableAnswer(metadata(turnIds(request).at(-1)!, id) + "Held answer");
        stream.push({ type: "done", reason: "stop", message });
      },
    };
  };
  return {
    ...f,
    engine,
    classify,
    launches,
    promotionResults,
    createPromotion,
    submit,
    openAttention,
    openDiscussion,
    send,
    doc,
    page,
    hold,
    close,
    beforeTool: (hook?: () => Promise<void>) => {
      beforeTool = hook;
    },
    setContextLimit: (limit: number) => {
      contextLimit = limit;
    },
    setDecision: (id: string | null | undefined) => {
      decision = id;
    },
    setResponse: (fn: typeof response) => {
      response = fn;
    },
    setTodos: (todos: ProjectTodo[]) => {
      items = todos;
    },
  };
}

it("reopens both A ranges around B with exact work ownership across a split history page", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cake-focus-ranges-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "coordinator.sqlite");
  const read = (f: Awaited<ReturnType<typeof fixture>>, cursor?: string) => {
    const { root } = f.engine;
    return root.commit(async (tx) => {
      const live = await tx.doc(LiveDoc, root.id);
      const { attribution, ranges } = await readTaskRanges(tx, root.id, cursor === undefined);
      return readDurableOriginalPage(
        {
          entries: (query, limit, next) =>
            tx.scanEntries({ ...query, conversationId: root.id }, limit, next),
        },
        cursor,
        await readDurableActiveTools(tx, root.id),
        undefined,
        undefined,
        attribution.inputs,
        undefined,
        live?.generation?.message
          ? { id: `live-${live.run?.taskId}`, message: live.generation.message }
          : undefined,
        true,
        undefined,
        ranges,
      );
    }, context);
  };
  const a = todo(A);
  const b = todo(B);
  const sessionId = CAKE_CHAT_SESSION_ID;
  const focused = (page: Awaited<ReturnType<typeof read>>, task = a) =>
    page.parts.filter((part) => todoMessageMatches(part, sessionId, task));
  const f = await fixture(file);
  const first = f.hold();
  const sentA = await f.submit("Ask A1", f.engine.root, "followUp", A);
  await first.started;
  const sentB = await f.submit("Ask B", f.engine.root, "followUp", B);
  expect(focused(await read(f)).some((part) => part.taskFocus?.active)).toBe(true);
  expect(focused(await read(f), b)).toEqual([]);
  const reasoning = { type: "thinking" as const, thinking: "Visible A1 thinking" };
  first.stream.push({ type: "start", partial: durableAnswer("", [reasoning]) });
  first.stream.push({
    type: "thinking_delta",
    contentIndex: 0,
    delta: reasoning.thinking,
    partial: durableAnswer("", [reasoning]),
  });
  await expect
    .poll(async () => focused(await read(f)).map((part) => part.kind))
    .toContain("reasoning");
  const toolReady = Promise.withResolvers<void>();
  const finishTool = Promise.withResolvers<void>();
  f.beforeTool(async () => {
    toolReady.resolve();
    await finishTool.promise;
  });
  const tool = {
    type: "toolCall" as const,
    id: "focus-a1-tool",
    name: "create_task",
    arguments: {},
  };
  const toolRound = durableAnswer("", [reasoning, tool]);
  first.stream.push({ type: "done", reason: "toolUse", message: toolRound });
  try {
    await toolReady.promise;
    expect(focused(await read(f))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "tool", id: "tool-focus-a1-tool", state: "running" }),
      ]),
    );
    expect(focused(await read(f), b)).toEqual([]);
  } finally {
    finishTool.resolve();
  }
  const finalA = f.hold();
  await finalA.started;
  const interim = durableAnswer("A1 streamed reply");
  finalA.stream.push({ type: "start", partial: interim });
  finalA.stream.push({
    type: "text_delta",
    contentIndex: 0,
    delta: "A1 streamed reply",
    partial: interim,
  });
  await expect
    .poll(async () =>
      focused(await read(f)).find((part) => part.kind === "text" && part.status === "streaming"),
    )
    .toMatchObject({ text: "A1 streamed reply" });
  f.setResponse(() => durableAnswer("B response"));
  finalA.stream.push({ type: "done", reason: "stop", message: durableAnswer("A1 final reply") });
  expect((await sentA.wait(context)).status).toBe("done");
  expect((await sentB.wait(context)).status).toBe("done");
  await f.engine.root.commit(async (tx) => {
    for (let i = 0; i < 195; i++)
      await tx.appendEntry(UserEntry, f.engine.root.id, {
        model: [{ role: "user", timestamp: 1000 + i, content: `Unrelated ${i}` }],
      });
  }, context);
  f.setResponse(() => durableAnswer("A2 final reply"));
  expect(
    (await (await f.submit("Ask A2", f.engine.root, "followUp", A)).wait(context)).status,
  ).toBe("done");
  await f.close();
  const reopened = await fixture(file);
  const newest = await read(reopened);
  expect(newest.cursor).toBeDefined();
  const earlier = await read(reopened, newest.cursor);
  const label = (part: (typeof earlier.parts)[number]) =>
    part.kind === "text" || part.kind === "reasoning"
      ? part.text
      : part.kind === "tool"
        ? part.state
        : part.kind;
  expect(focused(earlier).map(label)).toEqual(["Ask A1", "Visible A1 thinking", "success"]);
  expect(focused(newest).map(label)).toEqual(["A1 final reply", "Ask A2", "A2 final reply"]);
  expect(focused(newest, b).map(label)).toEqual(["Ask B", "B response"]);
  expect([...focused(earlier), ...focused(newest)].every((part) => !part.taskFocus?.active)).toBe(
    true,
  );
});

it.each(["AttentionItem", "RecommendedTodo"] as const)(
  "projects the %s trigger and live and settled replies by ID without backfilling old triggers",
  async (tag) => {
    const f = await fixture();
    f.setResponse(() => durableAnswer("Legacy reply"));
    await (await f.openDiscussion(tag, A, true)).wait(context);
    const held = f.hold();
    const clicked = await f.openDiscussion(tag, B);
    await held.started;
    const readLive = () =>
      readDurableOriginalPage(
        f.engine.root,
        undefined,
        undefined,
        undefined,
        undefined,
        {},
        undefined,
        {
          id: "live",
          message: durableAnswer("New reply"),
        },
      );
    const { parts, live } = await readLive();
    const marker = { kind: "context", title: "Discussing", taskTodoId: B, text: todo(B).title };
    expect(parts.filter((part) => part.kind === "context" && part.taskTodoId)).toEqual([
      expect.objectContaining(marker),
    ]);
    expect(
      parts.find((part) => part.kind === "text" && part.text === "Legacy reply"),
    ).not.toHaveProperty("taskTodoId");
    expect(live?.project({ id: "live", message: durableAnswer("New reply") })).toEqual([
      expect.objectContaining({
        kind: "text",
        text: "New reply",
        status: "streaming",
        taskTodoId: B,
      }),
    ]);
    held.stream.push({ type: "done", reason: "stop", message: durableAnswer("New reply") });
    await clicked.wait(context);
    expect(
      (await f.page()).parts.find((part) => part.kind === "text" && part.text === "New reply"),
    ).toMatchObject({ taskTodoId: B });
    f.setResponse(undefined);
    const followUp = await f.send("Keep going");
    expect((await f.doc())?.inputs[String(followUp.entry)]?.todoId).toBe(B);
    expect(f.classify).not.toHaveBeenCalled();
  },
);

it("keeps selected turns through queueing, unrelated replies and SQLite reopen without inheriting after exit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-conversation-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "chat.sqlite");
  const f = await fixture(database);
  const held = f.hold();
  const one = await f.submit("Entirely different subject", f.engine.root, "followUp", B);
  const request = await held.started;
  const before = await readDurableOriginalPage(f.engine.root);
  expect(
    before.parts.findLast((part) => part.kind === "text" && part.role === "user"),
  ).toMatchObject({ taskTodoId: B, text: "Entirely different subject" });
  const two = await f.submit("Another unrelated question", f.engine.root, "followUp", B);
  const three = await f.submit("Switch tasks", f.engine.root, "followUp", A);
  f.setTodos([{ ...todo(A), state: "done" }, todo(B)]);
  held.finish(request, A);
  f.setDecision(B);
  for (const s of [one, two, three]) expect((await s.wait(context)).status).toBe("done");
  const roles = async (reader: typeof f) =>
    (await reader.page()).parts.flatMap((p) => (p.kind === "text" ? [[p.role, p.taskTodoId]] : []));
  const expected = [
    ["user", B],
    ["assistant", B],
    ["user", B],
    ["assistant", B],
    ["user", A],
    ["assistant", A],
  ];
  expect(await roles(f)).toEqual(expected);
  await f.close();
  const reopened = await fixture(database);
  expect(await roles(reopened)).toEqual(expected);
  expect(
    await previousDurableTaskContext(reopened.engine.root, [], [todo(A), todo(B)]),
  ).toBeUndefined();
  reopened.setDecision(B);
  const unselected = await reopened.send("Normal chat");
  expect((await reopened.doc())?.inputs[String(unselected.entry)]?.todoId).toBe(B);
  const ambiguous = await reopened.submit("Compare both", reopened.engine.root, "followUp", null);
  await ambiguous.wait(context);
  expect((await roles(reopened)).slice(-2)).toEqual([
    ["user", null],
    ["assistant", null],
  ]);
});

it("keeps an admitted reply when its task leaves the open list but rejects new selection and inference", async () => {
  const f = await fixture();
  const held = f.hold();
  const first = await f.submit("Startup");
  const request = await held.started;
  const queued = await f.submit("Navigation", f.engine.root, "followUp", B);
  f.setTodos([todo(A)]);
  held.finish(request);
  await first.wait(context);
  const result = await queued.wait(context);
  if (result.status !== "done" || result.type !== "input") throw new Error("Expected input");
  expect((await f.doc())?.inputs[String(result.entry)]?.todoId).toBe(B);
  await expect(f.submit("Another reply", f.engine.root, "followUp", B)).rejects.toThrow(
    /unavailable/,
  );
  f.setDecision(B);
  const inferred = await f.send("Unselected message");
  expect((await f.doc())?.inputs[String(inferred.entry)]?.todoId).toBeNull();
});

it("rejects stale, foreign, completed and snoozed choices without reopening or falling back", () => {
  for (const items of [
    undefined,
    [],
    [todo(A)],
    [{ ...todo(B), state: "done" as const }],
    [{ ...todo(B), snoozedUntil: "2099-01-01T00:00:00Z" }],
  ])
    expect(() => submittedTaskContext(B, items)).toThrow(/unavailable/);
});

it("makes attention selection authoritative for the next human message and coherent follow-ups without inference or task creation", async () => {
  const f = await fixture();
  await f.send("Task A");
  await (await f.openAttention(B)).wait(context);
  const held = f.hold();
  const first = await f.submit("Proceed with that recommendation");
  const request = await held.started;
  expect(JSON.stringify(request)).toContain(`mode=\\"selected\\"`);
  expect(Object.values((await f.doc())?.inputs ?? {}).at(-1)).toMatchObject({
    pending: false,
    todoId: B,
  });
  await expect(
    assertTaskCreationAllowed(f.engine.root, f.engine.harness, f.engine.storage),
  ).rejects.toThrow("existing to-do");
  // Even an explicit-looking model transition cannot replace the user's first selected send.
  held.stream.push({
    type: "done",
    reason: "stop",
    message: durableAnswer(
      `<cake-todo>${JSON.stringify({ turnId: turnIds(request).at(-1), todoId: A, newTopic: true })}</cake-todo>Selected answer`,
    ),
  });
  const settled = await first.wait(context);
  expect(settled.status).toBe("done");
  f.setDecision(undefined);
  const second = await f.send("And check that detail too");
  f.setDecision(A);
  const third = await f.send("Continue checking it");
  const doc = await f.doc();
  if (settled.status !== "done" || settled.type !== "input") throw new Error("Expected input");
  for (const entry of [settled.entry, second.entry, third.entry])
    expect(doc?.inputs[String(entry)]).toMatchObject({ pending: false, todoId: B });
  expect(f.requests).toHaveLength(5);
  expect(f.classify).not.toHaveBeenCalled();
  expect(JSON.stringify((await f.page()).parts)).not.toContain("cake-task-context");
});

it("honors later attention selection and deliberate topic transitions, then resumes ordinary inference", async () => {
  const f = await fixture();
  await (await f.openAttention(B)).wait(context);
  await f.send("Follow B");
  await (await f.openAttention(A)).wait(context);
  f.setDecision(B);
  const selected = await f.send("Follow selected A");
  expect((await f.doc())?.inputs[String(selected.entry)]?.todoId).toBe(A);
  f.setResponse((request) =>
    durableAnswer(
      `<cake-todo>${JSON.stringify({ turnId: turnIds(request).at(-1), todoId: null, newTopic: true })}</cake-todo>Different topic`,
    ),
  );
  const unrelated = await f.send("New topic: what is the weather?");
  expect((await f.doc())?.inputs[String(unrelated.entry)]).toMatchObject({
    todoId: null,
    contextEnded: true,
  });
  // A display-only repair must not revive the ended context handoff.
  const registry = new CakeOperationRegistry(
    taskAttributionOperations({
      conversation: () => f.engine.root,
      todos: () => [todo(A), todo(B)],
    }),
  );
  await registry.invoke(
    { command: "messages.set-todo", input: { entryId: String(unrelated.entry), todoId: A } },
    { signal: new AbortController().signal, toolCallId: "repair", runtime: {} },
  );
  expect((await f.doc())?.inputs[String(unrelated.entry)]?.contextEnded).toBe(true);
  f.setResponse(undefined);
  f.setDecision(B);
  const normal = await f.send("Now navigation");
  expect((await f.doc())?.inputs[String(normal.entry)]?.todoId).toBe(B);
  expect(
    JSON.stringify(f.requests.at(-1)?.messages.findLast((message) => message.role === "user")),
  ).not.toContain("cake-task-context");
});

it("captures queued selection changes without allowing a late prior-task response to restore its context", async () => {
  const C = "00000000-0000-4000-8000-000000000003";
  const f = await fixture();
  f.setTodos([todo(A), todo(B), todo(C)]);
  const held = f.hold();
  const old = await f.submit("Old A question");
  const request = await held.started;
  await expect(
    assertTaskCreationAllowed(f.engine.root, f.engine.harness, f.engine.storage),
  ).resolves.toBeUndefined();
  const attentionB = await f.openAttention(B);
  const sendB = await f.submit("Queued B reply");
  const attentionC = await f.openAttention(C);
  const sendC = await f.submit("Queued C reply");
  held.finish(request, A);
  await Promise.all([old, attentionB, attentionC].map((s) => s.wait(context)));
  for (const [submission, todoId] of [
    [sendB, B],
    [sendC, C],
  ] as const) {
    const result = await submission.wait(context);
    if (result.status !== "done" || result.type !== "input") throw new Error("Expected input");
    expect((await f.doc())?.inputs[String(result.entry)]?.todoId).toBe(todoId);
  }
  const follow = await f.send("Keep going");
  expect((await f.doc())?.inputs[String(follow.entry)]?.todoId).toBe(C);
});

it("does not consume withdrawn attention and preserves explicit context across queue edits and steering", async () => {
  const f = await fixture();
  const held = f.hold();
  const old = await f.submit("A question");
  const request = await held.started;
  const withdrawn = await f.openAttention(B);
  await f.engine.harness.abortSubmission(withdrawn.id, context, f.engine.root.id);
  const inbox = (await f.engine.harness.snapshot(InboxDoc, f.engine.root.id, context))?.items ?? [];
  expect(
    await previousDurableTaskContext(f.engine.root, inbox, [todo(A), todo(B)]),
  ).toBeUndefined();
  const attention = await f.openAttention(B);
  const current =
    (await f.engine.harness.snapshot(InboxDoc, f.engine.root.id, context))?.items ?? [];
  const selected = await previousDurableTaskContext(f.engine.root, current, [todo(A), todo(B)]);
  expect(selected).toEqual({ todoId: B, first: true });
  const encoded = durableInputText(
    "Reply",
    [],
    false,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    f.engine.root.id,
    selected,
  );
  expect(
    durableInputPresentation(
      markDurableInputSteering(updateDurableInputText(encoded, "Edited reply")),
    ).taskContext,
  ).toEqual(selected);
  const steer = await f.submit("Steered B reply", f.engine.root, "steer");
  held.finish(request);
  await Promise.all([old, attention, steer].map((s) => s.wait(context)));
  const doc = await f.doc();
  expect(Object.values(doc?.inputs ?? {}).at(-1)).toMatchObject({ todoId: B });
});

it("recovers an unconsumed attention handoff and subsequent context from durable originals after reopening", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-explicit-task-context-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "chat.sqlite");
  const first = await fixture(database);
  await first.send("A question");
  await (await first.openAttention(B)).wait(context);
  await first.close();
  const second = await fixture(database);
  const follow = await second.send("Reply after restart");
  expect((await second.doc())?.inputs[String(follow.entry)]?.todoId).toBe(B);
  await second.close();
  const third = await fixture(database);
  const followAgain = await third.send("Continue after another restart");
  expect((await third.doc())?.inputs[String(followAgain.entry)]?.todoId).toBe(B);
});

it("uses only the normal conversation request for continuation, switch, explicit none and return, without metadata in prose", async () => {
  const f = await fixture();
  const decisions = [A, A, B, null, A];
  const entries: string[] = [];
  for (const [i, id] of decisions.entries()) {
    f.setDecision(id);
    entries.push(
      String(
        (
          await f.send(
            ["Startup", "Check config too", "Navigation instead", "Weather?", "Back to startup"][
              i
            ]!,
          )
        ).entry,
      ),
    );
  }
  const doc = await f.doc();
  expect(entries.map((entry) => doc?.inputs[entry])).toEqual(
    decisions.map((todoId, index) => ({
      pending: false,
      todoId,
      turnId: expect.any(String),
      topicTitle: [
        "Startup investigation",
        null,
        "Improve navigation",
        // "Same subject, no to-do" carries that subject on as a topic, never as nothing.
        "Improve navigation",
        "Startup investigation",
      ][index],
      ...(todoId ? null : { recallTopic: `topic-${entries[index]}` }),
    })),
  );
  const page = await f.page();
  expect(
    page.parts
      .filter((part) => part.kind === "text" && part.role === "user")
      .map((part) => (part.kind === "text" ? part.taskTodoId : undefined)),
  ).toEqual(decisions);
  expect(
    page.parts
      .filter((part) => part.kind === "text" && part.role === "assistant")
      .map((part) => (part.kind === "text" ? part.taskTodoId : undefined)),
  ).toEqual(decisions);
  expect(JSON.stringify(page.parts)).not.toContain("cake-todo");
  expect(JSON.stringify(page.parts)).not.toContain("cake-turn");
  expect(f.requests).toHaveLength(5);
  expect(f.classify).not.toHaveBeenCalled();
  const tasks = await f.engine.root.commit(
    (tx) => tx.scanTasks({ conversationId: f.engine.root.id, kind: "cake.task-attribution" }, 100),
    context,
  );
  expect(tasks.items).toEqual([]);
  // Earlier inputs are byte-identical across subsequent requests; no replayed classifier payload.
  expect(f.requests[1]?.messages.find((message) => message.role === "user")).toEqual(
    f.requests[0]?.messages.find((message) => message.role === "user"),
  );
});

it("persists first, continued and unlinked subject changes across pages and SQLite reopen without creating a to-do", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-topics-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "chat.sqlite");
  const f = await fixture(database);
  f.setTodos([]);
  f.setResponse((request, index) =>
    durableAnswer(
      `<cake-todo>${JSON.stringify({
        turnId: turnIds(request).at(-1),
        todoId: null,
        ...(index === 2
          ? {}
          : { newTopic: true, topicTitle: index === 1 ? "Button copy" : "Release timing" }),
      })}</cake-todo>Answer`,
    ),
  );
  await f.send("What should the button say?");
  await f.send("Any other wording?");
  // Force the first topic's reply and continuation across the original history boundary.
  await f.engine.root.commit(async (tx) => {
    for (let i = 0; i < 199; i++)
      await tx.appendEntry(AssistantEntry, f.engine.root.id, {
        model: [durableAnswer(`Activity ${i}`)],
      });
  }, context);
  await f.send("When is the next release?");
  expect(f.requests).toHaveLength(3);
  expect(f.classify).not.toHaveBeenCalled();
  expect(Object.values((await f.doc())?.inputs ?? {})).toMatchObject([
    { todoId: null, topicTitle: "Button copy" },
    { todoId: null, topicTitle: null },
    { todoId: null, topicTitle: "Release timing" },
  ]);
  await f.close();
  const reopened = await fixture(database);
  const latest = await reopened.page();
  expect(latest.cursor).toBeDefined();
  const older = await readDurableOriginalPage(
    reopened.engine.root,
    latest.cursor,
    undefined,
    undefined,
    undefined,
    (await reopened.doc())?.inputs,
  );
  const headings = (parts: typeof latest.parts) =>
    parts.flatMap((part) =>
      part.kind === "text" && typeof part.topicTitle === "string"
        ? [[part.role, part.topicTitle]]
        : [],
    );
  expect(headings(older.parts)).toEqual([["user", "Button copy"]]);
  expect(headings(latest.parts)).toEqual([["user", "Release timing"]]);
  const projected = await readDurableOriginalPage(
    reopened.engine.root,
    undefined,
    undefined,
    undefined,
    undefined,
    (await reopened.doc())?.inputs,
    undefined,
    undefined,
    true,
  );
  const inputIds = Object.keys((await reopened.doc())!.inputs).slice(0, 2);
  expect(projected.parts[0]).toMatchObject({
    role: "assistant",
    projectChatInput: {
      id: inputIds[1],
      title: "Button copy",
      earlierIds: [inputIds[0]],
    },
  });
  const create = vi.fn(async () => A);
  const topic = { title: "Button copy", inputIds };
  expect(await convertProjectChatTopic(reopened.engine.root, topic, create)).toBe(A);
  await expect(convertProjectChatTopic(reopened.engine.root, topic, create)).rejects.toThrow(
    /changed/,
  );
  expect(create).toHaveBeenCalledTimes(1);
  await reopened.close();
  const converted = await fixture(database);
  const after = await converted.page();
  expect(after.parts[0]).toMatchObject({ role: "assistant", taskTodoId: A });
  expect(after.parts.at(-1)).toMatchObject({ role: "assistant", taskTodoId: null });
  expect(Object.values((await converted.doc())!.inputs).map((input) => input.todoId)).toEqual([
    A,
    A,
    null,
  ]);
  expect(converted.requests).toHaveLength(0);
  expect(latest.parts[0]).toMatchObject({ role: "assistant", topicTitle: null });
  expect(reopened.requests).toHaveLength(0);
});

it("independently attributes repeated topic changes after omitted prefixes", async () => {
  const f = await fixture();
  const choices = [A, undefined, B, undefined, null, A];
  const expected = [A, null, B, null, null, A];
  for (const [index, choice] of choices.entries()) {
    f.setDecision(choice);
    const sent = await f.send(
      ["Startup", "Unmatched topic", "Navigation", "Another topic", "No task", "Return to startup"][
        index
      ]!,
    );
    expect((await f.doc())?.inputs[String(sent.entry)]).toMatchObject({
      pending: false,
      todoId: expected[index],
    });
  }
  expect(
    (await f.page()).parts.flatMap((part) =>
      part.kind === "text" && part.role === "user" ? [part.taskTodoId] : [],
    ),
  ).toEqual(expected);
  expect(f.requests).toHaveLength(choices.length);
  expect(JSON.stringify(f.requests[0])).toContain(
    JSON.stringify(TASK_ATTRIBUTION_INSTRUCTIONS).slice(1, -1),
  );
});

it("does not let cross-session reports decide for themselves or revise the preceding human turn", async () => {
  const f = await fixture();
  const human = await f.send("Startup");
  const before = await f.doc();
  f.setResponse((request) =>
    durableAnswer(
      turnIds(request)
        .flatMap((id) => (id ? [metadata(id, B)] : []))
        .join("") + "Report received",
    ),
  );
  const report = await f.send(
    `<cake-session-message>${JSON.stringify({
      version: 1,
      messageId: A,
      threadId: A,
      sequence: 1,
      expectsResponse: true,
      sender: { sessionId: "worker", title: "Navigation", kind: "project-session" },
    })}</cake-session-message>\nNavigation report`,
  );
  // The fixture deliberately gives the report a token: provenance still excludes it.
  expect((await f.doc())?.inputs[String(report.entry)]).toBeUndefined();
  expect((await f.doc())?.inputs[String(human.entry)]).toEqual(before?.inputs[String(human.entry)]);
  f.setResponse(undefined);
  f.setDecision(null);
  const next = await f.send("An unrelated human question");
  expect((await f.doc())?.inputs[String(next.entry)]).toMatchObject({
    pending: false,
    todoId: null,
  });
});

it("publishes follow-up, switch, none and return associations from the live stream before prose or completion", async () => {
  const f = await fixture();
  const decisions = [A, A, B, null, A];
  for (const [index, decision] of decisions.entries()) {
    const held = f.hold();
    const submission = await f.submit(
      ["Startup", "Check config too", "Navigation", "Weather?", "Back to startup"][index]!,
    );
    const request = await held.started;
    let unsubscribe = () => {};
    const settled = new Promise<void>((resolve) => {
      unsubscribe = f.engine.harness.observeCommits({
        advance(publication) {
          if (
            publication.changes.some(
              (change) =>
                change.type === "document" && change.record.kind === "cake.task-attribution",
            )
          )
            resolve();
        },
        end() {},
      }).detach;
    });
    const text = metadata(turnIds(request).at(-1)!, decision);
    held.stream.push({
      type: "text_delta",
      contentIndex: 0,
      delta: text,
      partial: durableAnswer(text),
    });
    await settled;
    unsubscribe();
    expect(
      (await f.page()).parts.findLast((part) => part.kind === "text" && part.role === "user"),
    ).toMatchObject({ taskTodoId: decision });
    held.finish(request, decision);
    await submission.wait(context);
  }
  expect(f.requests).toHaveLength(5);
  expect(f.classify).not.toHaveBeenCalled();
});

it("projects a newly admitted input pending while an old group exists, even before request preparation, then settles it", async () => {
  const f = await fixture();
  await f.send("Startup");
  const held = f.hold();
  const s = await f.submit("Navigation instead");
  const request = await held.started;
  const doc = await f.doc();
  const pending = Object.values(doc?.inputs ?? {}).find((value) => value.pending);
  expect(pending).toMatchObject({ pending: true, todoId: null });
  const parts = (await f.page()).parts;
  expect(parts.findLast((part) => part.kind === "text" && part.role === "user")).toMatchObject({
    taskAttributionPending: true,
  });
  // Projection defaults a token-bearing new turn to unresolved even if its doc write has not happened.
  const before = await readDurableOriginalPage(f.engine.root);
  expect(
    before.parts.findLast((part) => part.kind === "text" && part.role === "user"),
  ).toMatchObject({ taskAttributionPending: true });
  held.finish(request, B);
  await s.wait(context);
  expect(
    (await f.page()).parts.findLast((part) => part.kind === "text" && part.role === "user"),
  ).toMatchObject({ taskTodoId: B });
});

it("keeps an investigation asynchronous on a placed Project Chat voice input, accepts unrelated questions, then projects the worker continuation once", async () => {
  const f = await fixture(undefined, undefined, "fork");
  f.setResponse((request, index) => {
    const turn = turnIds(request).at(-1)!;
    if (index === 1 || index === 6)
      return durableAnswer("", [
        {
          type: "text",
          text:
            metadata(turn, A) +
            (index === 1 ? "[[cake:ack]] I'll check startup." : "Checking startup."),
        },
        { type: "toolCall", id: "investigate-" + index, name: "create_task", arguments: {} },
      ]);
    if (index === 3)
      return durableAnswer(
        metadata(turn, null) + "[[cake:answer]] It's Tuesday.\nCalendar details.",
      );
    if (index === 4)
      return durableAnswer("", [
        { type: "text", text: "Checking a log." },
        { type: "toolCall", id: "check", name: "create_task", arguments: {} },
      ]);
    if (index === 5)
      return durableAnswer("[[cake:result]] Startup waits on indexing.\nEvidence and next steps.");
    return durableAnswer(index === 2 ? "[[cake:display]] Startup is running." : "Started.");
  });
  const submit = async (text: string, id: string, report = false, voice = true) => {
    const content = durableInputText(
      text,
      [],
      false,
      false,
      report
        ? {
            handleId: A,
            task: "Startup",
            status: "complete",
            fastMode: false,
            resolvedModel: {
              requested: "current",
              source: "current",
              provider: "fixture",
              modelId: "fixture",
              thinkingLevel: "off",
              fallbacks: [],
            },
          }
        : undefined,
      { mode: voice ? "voice" : "text", remind: !report },
      undefined,
      undefined,
      false,
      report ? undefined : f.engine.root.id,
    );
    const admission = await f.engine.root.submit(
      { type: "input", content, requestId: id, whenBusy: "followUp" },
      context,
    );
    expect((await admission.wait(context)).status).toBe("done");
  };
  await submit("Investigate startup", "slow");
  expect(f.launches).toEqual([
    { name: "Startup", resultDelivery: "reply" },
    { name: "Review", resultDelivery: "notification" },
  ]);
  await submit("What day is it?", "quick");
  expect((await f.page()).parts.at(-1)).toMatchObject({
    voiceLine: "answer",
    text: "It's Tuesday.\nCalendar details.",
  });
  await submit("Indexing evidence", "report", true);
  await submit("Indexing evidence", "report", true);
  const parts = (await f.page()).parts.filter((p) => p.kind === "text" && p.role === "assistant");
  expect(parts).toHaveLength(5);
  expect(parts[3]).toMatchObject({
    backgroundInputId: expect.any(String),
    voiceLine: "display",
    text: "Checking a log.",
  });
  expect(parts[0]).toMatchObject({ voiceLine: "ack", text: "I'll check startup.", taskTodoId: A });
  expect(parts.at(-1)).toMatchObject({
    backgroundInputId: expect.any(String),
    voiceLine: "result",
    text: "Startup waits on indexing.\nEvidence and next steps.",
  });
  expect(JSON.stringify(parts)).not.toMatch(/cake-todo|\[\[cake:/);
  expect(f.requests).toHaveLength(5);
  expect(f.classify).not.toHaveBeenCalled();
  await submit("Check startup in text", "text", false, false);
  expect(f.launches[2]).toEqual({ name: "Startup" });
});

it.each(["create", "automatic", "reuse", "lookup"] as const)(
  "binds the original Project Chat input and replies after early commentary: %s",
  async (mode) => {
    const directory = await mkdtemp(join(tmpdir(), "cake-project-passage-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const database = join(directory, "chat.sqlite");
    const f = await fixture(database, undefined, mode);
    const items = [todo(A)];
    f.setTodos(items);
    f.setDecision(null);
    const earlier = await f.send("How should navigation work?");
    f.setResponse((request, index) => {
      const turn = turnIds(request).at(-1)!;
      if (index === 2)
        return durableAnswer("", [
          { type: "text", text: metadata(turn, null) + "Checking the project." },
          { type: "toolCall", id: "work", name: "create_task", arguments: {} },
        ]);
      return durableAnswer(
        (mode === "lookup" ? metadata(turn, A) : "") + "The implementation is underway.",
      );
    });
    const sent = await f.send("Build the navigation fix");
    const expected = mode === "create" || mode === "automatic" ? B : A;
    expect((await f.doc())?.inputs[String(sent.entry)]?.todoId).toBe(expected);
    expect(
      (await f.page()).parts.flatMap((p) => (p.kind === "text" ? [p.taskTodoId] : [])),
    ).toEqual([null, null, expected, expected, expected]);
    expect((await f.doc())?.inputs[String(earlier.entry)]?.todoId).toBeNull();
    expect(items).toHaveLength(expected === A ? 1 : 2);
    expect(f.requests).toHaveLength(3);
    f.setResponse(() => durableAnswer("It is Tuesday."));
    await f.send("What day is it?");
    expect(
      (await f.page()).parts
        .filter((p) => p.kind === "text")
        .slice(-2)
        .map((p) => p.taskTodoId),
    ).toEqual([null, null]);
    await f.close();
    const reopened = await fixture(database);
    expect(
      (await reopened.page()).parts.flatMap((p) => (p.kind === "text" ? [p.taskTodoId] : [])),
    ).toEqual([null, null, expected, expected, expected, null, null]);
    expect(reopened.requests).toHaveLength(0);
  },
);

const topicPrefix = (turnId: string, topicTitle: string) =>
  `<cake-todo>${JSON.stringify({ turnId, todoId: null, newTopic: true, topicTitle })}</cake-todo>`;
const promotionCall = (
  turnId: string,
  target: { title: string } | { todoId: string },
  id = "promote",
) => ({ type: "toolCall", id, name: "promote_topic", arguments: { turnId, target } }) as const;

async function sectionFacts(f: Awaited<ReturnType<typeof fixture>>) {
  // Test fixtures span at most three index backfill batches plus final read.
  for (let i = 0; i < 4; i++) {
    const index = await readProjectChatSections(f.engine.root, projectChatSessionId("/project"));
    if (index.facts) return index.facts;
  }
  throw new Error("Index did not finish");
}

it.each(["create", "link"] as const)(
  "promotes the live Topic (%s), replacing existing indexed headings without loading originals in the UI",
  async (mode) => {
    const directory = await mkdtemp(join(tmpdir(), "cake-promote-topic-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const database = join(directory, "chat.sqlite");
    const f = await fixture(database, undefined, "promotion");
    f.setResponse((request, index) => {
      const id = turnIds(request).at(-1)!;
      const prefix =
        index < 3
          ? topicPrefix(id, index === 1 ? "Release news" : "Focus handling")
          : metadata(id, null);
      return durableAnswer(prefix + `Reply ${index}`);
    });
    const unrelated = await f.send("Discuss release news");
    const first = await f.send("Discuss lost focus");
    const second = await f.send("Can we keep the focus ring?");
    await f.engine.root.commit(async (tx) => {
      const report = await tx.appendEntry(UserEntry, f.engine.root.id, {
        model: [
          {
            role: "user",
            timestamp: 27,
            content: durableInputText("Worker report", [], false, false, undefined, undefined, {
              _tag: "UpdateBatch",
              notices: [],
            }),
          },
        ],
      });
      expect(report.id).toBeGreaterThan(second.entry);
      // More than one history page, all owned by the intervening report.
      for (let i = 0; i < 201; i++)
        await tx.appendEntry(AssistantEntry, f.engine.root.id, {
          model: [durableAnswer(`Background reply ${i}`)],
        });
    }, context);
    const original = await f.engine.root.entries({}, 250, undefined, context);
    const before = await sectionFacts(f);
    const marks = (facts: typeof before) =>
      createProjectChatScrollNavigator(facts, new Map()).marks;
    expect(marks(before).map(({ title, todoId }) => [title, todoId])).toEqual([
      ["Release news", undefined],
      ["Focus handling", undefined],
    ]);
    const held = createAssistantMessageEventStream();
    const finalRound = Promise.withResolvers<Context>();
    let id = "";
    const title = "Restore keyboard focus";
    f.setResponse((request) => {
      id = turnIds(request).at(-1)!;
      const target = mode === "create" ? { title } : { todoId: A };
      return durableAnswer("", [
        { type: "text", text: metadata(id, null) + "Checking how to track it." },
        promotionCall(id, target),
        promotionCall(id, target, "retry"),
      ]);
    });
    // Hold the provider's next round after both tool receipts. The renderer
    // must be able to project the changed section before a final response.
    const fake = vi.mocked(f.models.streamSimple);
    const initial = fake.getMockImplementation()!;
    fake.mockImplementationOnce((...args) => {
      fake.mockImplementationOnce((_model, request) => {
        finalRound.resolve(request);
        return held;
      });
      return initial(...args);
    });
    const sent = await f.submit("Let's implement the focus fix");
    await finalRound.promise;
    const todoId = mode === "create" ? id : A;
    expect(f.promotionResults).toEqual([
      { todoId, turns: 3 },
      { todoId, turns: 3 },
    ]);
    expect(f.createPromotion).toHaveBeenCalledTimes(mode === "create" ? 1 : 0);
    const recent = await f.page();
    expect(recent.cursor).toBeDefined();
    expect(recent.parts).not.toContainEqual(
      expect.objectContaining({ entryId: String(first.entry) }),
    );
    expect(recent.parts).toContainEqual(
      expect.objectContaining({ text: "Checking how to track it.", taskTodoId: todoId }),
    );
    const background = recent.parts.find(
      (part) => part.kind === "text" && part.text === "Background reply 200",
    );
    expect(background).toBeDefined();
    expect(background).not.toHaveProperty("taskTodoId");
    const changed = marks(await sectionFacts(f));
    expect(changed).toEqual([marks(before)[0], { ...marks(before)[1], todoId }]);
    const answer = durableAnswer(metadata(id, null) + "The focus work is tracked.");
    held.push({ type: "done", reason: "stop", message: answer });
    await sent.wait(context);
    await f.close();
    const reopened = await fixture(database, undefined, "promotion");
    const originalsAfter = await reopened.engine.root.entries(
      { maxEntryId: original.items[0]!.id },
      250,
      undefined,
      context,
    );
    expect(originalsAfter).toEqual(original);
    expect(marks(await sectionFacts(reopened))).toEqual(changed);
    const latest = await reopened.page();
    expect(latest.parts).toContainEqual(
      expect.objectContaining({ text: "The focus work is tracked.", taskTodoId: todoId }),
    );
    const older = await readDurableOriginalPage(
      reopened.engine.root,
      latest.cursor,
      undefined,
      undefined,
      undefined,
      (await reopened.doc())?.inputs,
      undefined,
      undefined,
      true,
    );
    const items = groupTranscriptParts(older.parts);
    const sections = projectChatPassages(items, false);
    for (const [entry, task] of [
      [unrelated.entry, undefined],
      [first.entry, todoId],
      [second.entry, todoId],
    ] as const) {
      const index = items.findIndex(
        (item) => item.kind === "text" && item.entryId === String(entry),
      );
      expect(index).toBeGreaterThanOrEqual(0);
      expect(sections[index]?.todoId).toBe(task);
      expect(items[index + 1]).toMatchObject({
        role: "assistant",
        ...(task ? { taskTodoId: task } : { taskTodoId: null }),
      });
    }
  },
);

it.each([
  { mode: "create", last: 13 },
  { mode: "link", last: 13 },
  { mode: "create", last: 14 },
  { mode: "link", last: 14 },
])(
  "starts promotion at the transcript's turn 13 split ($mode on turn $last)",
  async ({ mode, last }) => {
    const directory = await mkdtemp(join(tmpdir(), "cake-promote-topic-split-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const database = join(directory, "chat.sqlite");
    const f = await fixture(database, undefined, "promotion");
    const firstTitle = "Focus discussion";
    const message = (n: number) => `Focus follow-up ${n}`;
    const marks = async (fixture: typeof f) =>
      createProjectChatScrollNavigator(await sectionFacts(fixture), new Map()).marks;
    f.setResponse((request, index) => {
      const id = turnIds(request).at(-1)!;
      return durableAnswer(
        (index === 1 ? topicPrefix(id, firstTitle) : metadata(id, null)) + `Focus reply ${index}`,
      );
    });
    for (let i = 1; i < last; i++) await f.send(message(i));
    const held = f.hold();
    const trigger = await f.submit(message(last));
    const request = await held.started;
    const before = await marks(f);
    expect(before.map(({ title, todoId }) => [title, todoId])).toEqual([
      [firstTitle, undefined],
      // The split is by length, so the second section is still about the same thing.
      [firstTitle, undefined],
    ]);
    const id = turnIds(request).at(-1)!;
    const target = mode === "create" ? { title: "Track keyboard focus changes" } : { todoId: A };
    const todoId = mode === "create" ? id : A;
    f.setResponse(() => durableAnswer(`Focus reply ${last}`));
    held.stream.push({
      type: "done",
      reason: "toolUse",
      message: durableAnswer("", [promotionCall(id, target)]),
    });
    await trigger.wait(context);
    expect(f.promotionResults).toEqual([{ todoId, turns: last - 12 }]);
    expect(f.createPromotion).toHaveBeenCalledTimes(mode === "create" ? 1 : 0);
    await f.close();

    const reopened = await fixture(database, undefined, "promotion");
    const tracked = mode === "create" ? "Track keyboard focus changes" : todo(A).title;
    expect(await marks(reopened)).toEqual([before[0], { ...before[1], todoId, title: tracked }]);
    const { parts } = await reopened.page();
    const items = groupTranscriptParts(parts);
    const sections = projectChatPassages(items, false);
    expect(sections.filter((section) => section.start)).toEqual([
      expect.objectContaining({ title: firstTitle, todoId: undefined }),
      expect.objectContaining({ fallbackTitle: tracked, todoId }),
    ]);
    expect(
      items.flatMap((item, index) =>
        item.kind === "text" ? [[item.text, item.taskTodoId, sections[index]?.startIndex]] : [],
      ),
    ).toEqual(
      Array.from({ length: last }, (_, i) => {
        const n = i + 1;
        const owner = n <= 12 ? null : todoId;
        const start = n <= 12 ? 0 : 24;
        return [
          [message(n), owner, start],
          [`Focus reply ${n}`, owner, start],
        ];
      }).flat(),
    );
  },
);

it("rejects stale turns, missing/archived targets and failed creation without claiming history", async () => {
  const f = await fixture(undefined, undefined, "promotion");
  f.setTodos([{ ...todo(B), state: "done" }]);
  f.setDecision(null);
  const first = await f.send("Explore startup traces");
  const oldId = (await f.doc())!.inputs[String(first.entry)]!.turnId!;
  f.createPromotion.mockRejectedValueOnce(new Error("To-do list is full"));
  f.setResponse((request, index) => {
    const id = turnIds(request).at(-1)!;
    return index === 2
      ? durableAnswer("", [
          promotionCall(oldId, { title: "Stale outcome" }, "stale"),
          promotionCall(id, { todoId: A }, "missing"),
          promotionCall(id, { todoId: B }, "archived"),
          promotionCall(id, { title: "Get better startup traces" }, "failed"),
        ])
      : durableAnswer("Could not track startup yet.");
  });
  const failed = await f.send("Let's get better startup traces");
  expect(f.promotionResults).toEqual([
    expect.stringContaining("current human"),
    expect.stringContaining("open to-do"),
    expect.stringContaining("open to-do"),
    expect.stringContaining("list is full"),
  ]);
  expect((await f.doc())?.inputs).toMatchObject({
    [first.entry]: { todoId: null },
    [failed.entry]: { todoId: null },
  });
  f.setResponse((request, index) =>
    index === 4
      ? durableAnswer("", [
          promotionCall(turnIds(request).at(-1)!, { title: "Get better startup traces" }),
        ])
      : durableAnswer("Tracked startup."),
  );
  const next = await f.send("Try tracking the same work again");
  const info = (await f.doc())!.inputs[String(next.entry)]!;
  // The failed turn was never labelled, so it is not assumed to continue the first one.
  expect(f.promotionResults.at(-1)).toEqual({ todoId: info.turnId, turns: 2 });
  expect(f.createPromotion).toHaveBeenCalledTimes(2);
});

it("does not claim across a fresh tool-only topic, a historical correction, or explicit selection", async () => {
  const f = await fixture(undefined, undefined, "promotion");
  f.setDecision(null);
  const previous = await f.send("Talk about release timing");
  f.setResponse((request, index) => {
    const id = turnIds(request).at(-1)!;
    return index === 2
      ? durableAnswer("", [
          { type: "text", text: topicPrefix(id, "Focus handling") },
          promotionCall(id, { todoId: A }),
        ])
      : durableAnswer("Done.");
  });
  const fresh = await f.send("New topic: act on focus handling");
  expect(f.promotionResults.at(-1)).toEqual({ todoId: A, turns: 1 });
  const [correction] = taskAttributionOperations({
    conversation: () => f.engine.root,
    todos: () => [todo(A), todo(B)],
  });
  await correction!.execute(
    { entryId: String(fresh.entry), todoId: null },
    { signal: new AbortController().signal, toolCallId: "correct", runtime: {} },
  );
  f.setResponse((request, index) =>
    index % 2 === 0
      ? durableAnswer("", [promotionCall(turnIds(request).at(-1)!, { todoId: B })])
      : durableAnswer("Done."),
  );
  await f.send("Track this continuation separately");
  expect(f.promotionResults.at(-1)).toEqual({ todoId: B, turns: 1 });
  const selected = await f.submit(
    "Continue the explicitly selected to-do",
    f.engine.root,
    "followUp",
    A,
  );
  await selected.wait(context);
  expect(f.promotionResults.at(-1)).toEqual(expect.stringContaining("explicit grouping"));
  expect((await f.doc())?.inputs[String(previous.entry)]?.todoId).toBeNull();
  expect((await f.doc())?.inputs[String(fresh.entry)]).toMatchObject({
    todoId: null,
    corrected: true,
  });
});

it("reuses a concurrent manual Make to-do instead of creating a second item", async () => {
  const f = await fixture(undefined, undefined, "promotion");
  f.setDecision(null);
  const earlier = await f.send("How should we handle focus?");
  const held = f.hold();
  const triggering = await f.submit("Let's implement it");
  const request = await held.started;
  await convertProjectChatTopic(
    f.engine.root,
    { title: "Focus handling", inputIds: [String(earlier.entry)] },
    async () => B,
  );
  const id = turnIds(request).at(-1)!;
  held.stream.push({
    type: "done",
    reason: "toolUse",
    message: durableAnswer("", [
      promotionCall(id, { title: "Focus handling" }),
      promotionCall(id, { todoId: B }, "reuse-manual"),
    ]),
  });
  await triggering.wait(context);
  expect(f.createPromotion).not.toHaveBeenCalled();
  expect(f.promotionResults).toEqual([expect.stringContaining(B), { todoId: B, turns: 1 }]);
  expect(Object.values((await f.doc())!.inputs).map((input) => input.todoId)).toEqual([B, B]);
});

it("refuses promotion from a generation shared by two steered human inputs", async () => {
  const f = await fixture(undefined, undefined, "promotion");
  f.setDecision(null);
  const held = f.hold();
  const one = await f.submit("Should we improve startup?");
  const request = await held.started;
  const two = await f.submit("Different subject: improve navigation", f.engine.root, "steer");
  f.setResponse((req, index) =>
    index === 2
      ? durableAnswer("", [promotionCall(turnIds(req).at(-1)!, { title: "Navigation changes" })])
      : durableAnswer("The changes are separate."),
  );
  held.stream.push({
    type: "done",
    reason: "toolUse",
    message: durableAnswer("", [
      { type: "text", text: metadata(turnIds(request).at(-1)!, null) },
      { type: "toolCall", id: "first-round", name: "create_task", arguments: {} },
    ]),
  });
  await Promise.all([one.wait(context), two.wait(context)]);
  expect(f.promotionResults).toEqual([expect.stringContaining("single current human")]);
  expect(f.createPromotion).not.toHaveBeenCalled();
  expect(Object.values((await f.doc())!.inputs).map((input) => input.todoId)).toEqual([null, null]);
});

it("supports a new to-do created mid-response without an attribution-only model/tool round", async () => {
  const f = await fixture();
  f.setTodos([todo(A)]);
  f.setResponse((request, index) =>
    index === 1
      ? durableAnswer("", [{ type: "toolCall", id: "create", name: "create_task", arguments: {} }])
      : durableAnswer(metadata(turnIds(request).at(-1)!, B) + "Created navigation"),
  );
  const sent = await f.send("Create navigation work");
  expect((await f.doc())?.inputs[String(sent.entry)]).toMatchObject({ pending: false, todoId: B });
  expect(f.requests).toHaveLength(2);
  expect(f.classify).not.toHaveBeenCalled();
});

it("links exact persisted prose after create/select, never partials, acknowledgements or unassigned turns", async () => {
  const attached = vi.fn<AttachTodoResponse>(async () => undefined);
  const f = await fixture(undefined, attached);
  f.setTodos([todo(A)]);
  f.setResponse((request, index) =>
    index === 1
      ? durableAnswer("", [{ type: "toolCall", id: "create", name: "create_task", arguments: {} }])
      : durableAnswer(
          metadata(turnIds(request).at(-1)!, B) + "Set navigation defaults on first launch.",
        ),
  );
  const first = await f.send("Create navigation work");
  await vi.waitFor(() =>
    expect(attached).toHaveBeenCalledExactlyOnceWith(
      B,
      messageReference(CAKE_CHAT_SESSION_ID, String(first.answer)),
      "Set navigation defaults on first launch.".length,
    ),
  );
  await (await f.openAttention(A)).wait(context);
  const held = f.hold();
  const selected = await f.submit("Please follow the selected task");
  await held.started;
  const message = durableAnswer("Profile config parsing twice before changing startup.");
  held.stream.push({ type: "start", partial: message });
  expect(attached).toHaveBeenCalledTimes(1);
  held.stream.push({ type: "done", reason: "stop", message });
  const result = await selected.wait(context);
  if (result.status !== "done" || result.type !== "input") throw new Error("Expected input");
  await vi.waitFor(() =>
    expect(attached).toHaveBeenLastCalledWith(
      A,
      messageReference(CAKE_CHAT_SESSION_ID, String(result.answer)),
      message.content[0]?.type === "text" ? message.content[0].text.length : 0,
    ),
  );
  f.setResponse((request) =>
    durableAnswer(metadata(turnIds(request).at(-1)!, A) + "**Got it. I’ll take a look.**"),
  );
  await f.send("Continue startup");
  for (const text of [
    "[[cake:ack]] Got it.",
    "[[cake:ack]] I'll investigate startup.",
    "[[cake:answer]] Noted.",
  ]) {
    f.setResponse((request) =>
      durableAnswer("", [
        { type: "text", text: metadata(turnIds(request).at(-1)!, A) + text.slice(0, 6) },
        { type: "text", text: text.slice(6) },
      ]),
    );
    await f.send("Keep checking startup");
  }
  f.setResponse((request) =>
    durableAnswer(
      `<cake-todo>${JSON.stringify({ turnId: turnIds(request).at(-1), todoId: null, newTopic: true })}</cake-todo>Different topic: configure three hostnames.`,
    ),
  );
  await f.send("New topic");
  f.setResponse(() => durableAnswer("No assignment, although this answer has lots of details."));
  await f.send("Unassigned");
  await f.close();
  expect(attached).toHaveBeenCalledTimes(2);
});

it("links persisted tool-round prose before a later acknowledgement and excludes tool output", async () => {
  const attached = vi.fn<AttachTodoResponse>(async () => undefined);
  const f = await fixture(undefined, attached);
  const prose = "Navigation should load only the current project at launch.";
  f.setResponse((request, index) =>
    index === 1
      ? durableAnswer("", [
          { type: "text", text: metadata(turnIds(request).at(-1)!, A) + prose },
          { type: "toolCall", id: "create", name: "create_task", arguments: {} },
        ])
      : durableAnswer("Done."),
  );
  const final = await f.send("Check startup before saving");
  await f.close();
  expect(attached).toHaveBeenCalledTimes(1);
  const call = attached.mock.calls[0]!;
  expect(call[0]).toBe(A);
  expect(call[2]).toBe(prose.length);
  expect(parseSessionLink(call[1])?.messageId).not.toBe(String(final.answer));
});

it("does not link a single combined answer to either of two different steered tasks", async () => {
  const attached = vi.fn<AttachTodoResponse>(async () => undefined);
  const f = await fixture(undefined, attached);
  const held = f.hold();
  const first = await f.submit("Check startup");
  const request = await held.started;
  const second = await f.submit("Also fix navigation", f.engine.root, "steer");
  f.setResponse((req) =>
    durableAnswer(
      metadata(turnIds(req).at(-1)!, B) + "The two tasks need different startup changes.",
    ),
  );
  held.stream.push({
    type: "done",
    reason: "toolUse",
    message: durableAnswer("", [
      { type: "text", text: metadata(turnIds(request).at(-1)!, A) },
      { type: "toolCall", id: "create", name: "create_task", arguments: {} },
    ]),
  });
  const [one, two] = await Promise.all([first.wait(context), second.wait(context)]);
  if (
    one.status !== "done" ||
    two.status !== "done" ||
    one.type !== "input" ||
    two.type !== "input"
  )
    throw new Error("Expected inputs");
  expect(one.answer).toBe(two.answer);
  const doc = await f.doc();
  expect(doc?.inputs[String(one.entry)]?.todoId).toBe(A);
  expect(doc?.inputs[String(two.entry)]?.todoId).toBe(B);
  await f.close();
  expect(attached).not.toHaveBeenCalled();
});

it("reconciles only a proven pending generation after reopening SQLite", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cake-todo-response-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const database = join(dir, "coordinator.sqlite");
  const before = await fixture(database);
  await before.send("Historical answer");
  await before.close();
  const interrupted = vi.fn<AttachTodoResponse>(async () => {
    throw new Error("Application commit interrupted");
  });
  const enabled = await fixture(database, interrupted);
  const response = await enabled.send("A new proven answer");
  await enabled.close();
  expect(interrupted).toHaveBeenCalled();
  const attached = vi.fn<AttachTodoResponse>(async () => undefined);
  const resumed = await fixture(database, attached);
  await vi.waitFor(() =>
    expect(attached).toHaveBeenCalledExactlyOnceWith(
      A,
      messageReference(CAKE_CHAT_SESSION_ID, String(response.answer)),
      "Normal streamed answer".length,
    ),
  );
  await resumed.close();
  await (await fixture(database, attached)).close();
  expect(attached).toHaveBeenCalledTimes(1);
});

it.each(["invalid", "unknown", "completed", "missing", "duplicate"])(
  "settles %s decisions ungrouped before prose rather than inheriting a previous task",
  async (mode) => {
    const f = await fixture();
    await f.send("Startup");
    if (mode === "completed") f.setTodos([todo(A), { ...todo(B), state: "done" }]);
    f.setResponse((request) => {
      const id = turnIds(request).at(-1)!;
      const block =
        mode === "invalid"
          ? '<cake-todo>{"turnId":"bad","todoId":null}</cake-todo>'
          : mode === "missing"
            ? ""
            : metadata(id, mode === "unknown" ? "00000000-0000-4000-8000-000000000099" : B);
      const answer = durableAnswer(
        block + (mode === "duplicate" ? metadata(id, A) : "") + "Other subject",
      );
      return answer;
    });
    const sent = await f.submit("Other subject");
    await sent.wait(context);
    const user = (await f.page()).parts.findLast(
      (part) => part.kind === "text" && part.role === "user",
    );
    expect(user).toMatchObject({ taskTodoId: null });
    expect(user).not.toHaveProperty("taskAttributionPending");
    const doc = await f.doc();
    expect(Object.values(doc?.inputs ?? {}).at(-1)).toMatchObject({
      pending: false,
      todoId: null,
      responseStarted: true,
    });
    expect(JSON.stringify((await f.page()).parts)).not.toContain("cake-todo");
  },
);

it("never applies an earlier decision to a queued or later input, and ignores repeated old IDs", async () => {
  const f = await fixture();
  const held = f.hold();
  const first = await f.submit("Startup");
  const request = await held.started;
  const oldId = turnIds(request).at(-1)!;
  const second = await f.submit("Navigation queued");
  f.setResponse((req) =>
    durableAnswer(metadata(oldId, A) + metadata(turnIds(req).at(-1)!, B) + "Navigation"),
  );
  held.finish(request, A);
  await first.wait(context);
  await second.wait(context);
  expect(
    (await f.page()).parts
      .filter((part) => part.kind === "text" && part.role === "user")
      .map((part) => (part.kind === "text" ? part.taskTodoId : undefined)),
  ).toEqual([A, B]);
  f.setResponse(() => durableAnswer("Stale" + metadata(oldId, B)));
  const last = await f.send("Unassigned new input");
  expect((await f.doc())?.inputs[String(last.entry)]).toMatchObject({
    pending: false,
    todoId: null,
    responseStarted: true,
  });
});

it("binds overlapping steered input decisions individually, never promoting an older result", async () => {
  const f = await fixture();
  const held = f.hold();
  const first = await f.submit("Startup");
  const request = await held.started;
  const oldId = turnIds(request).at(-1)!;
  const second = await f.submit("Switch now", f.engine.root, "steer");
  f.setResponse((req) =>
    durableAnswer(metadata(oldId, B) + metadata(turnIds(req).at(-1)!, B) + "Switched"),
  );
  held.finish(request, A);
  await first.wait(context);
  await second.wait(context);
  const inputs = Object.values((await f.doc())?.inputs ?? {});
  expect(inputs[0]).toMatchObject({ todoId: A });
  expect(inputs[1]).toMatchObject({ todoId: B });
});

it("keeps omitted and explicit decisions and manual corrections across SQLite reopen without model replay", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-task-attribution-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "chat.sqlite");
  const f = await fixture(database);
  f.setTodos([todo(A)]);
  const first = await f.send("Startup");
  f.setDecision(undefined);
  const second = await f.send("Missing decision");
  const originals = await f.engine.root.entries({}, 100, undefined, context);
  const archived = { ...todo(B), state: "done" as const };
  const lookup = vi.fn(async (ids: readonly string[], _signal: AbortSignal) =>
    [todo(A), archived].filter((item) => ids.includes(item.id)),
  );
  const registry = new CakeOperationRegistry(
    taskAttributionOperations({
      conversation: () => f.engine.root,
      todos: lookup,
    }),
  );
  const invoke = (entryId: string, todoId: string | null) =>
    registry.invoke(
      { command: "messages.set-todo", input: { entryId, todoId } },
      { signal: new AbortController().signal, toolCallId: "repair", runtime: {} },
    );
  await invoke(String(first.entry), B);
  expect(lookup).toHaveBeenCalledWith([B], expect.any(AbortSignal));
  // Once prose has started, omitted metadata is settled and explicitly repairable.
  await invoke(String(second.entry), null);
  await expect(invoke("9007199254740992", A)).rejects.toThrow("Invalid original");
  expect(lookup).toHaveBeenCalledTimes(1);
  await expect(invoke(String(first.entry), "00000000-0000-4000-8000-000000000099")).rejects.toThrow(
    "not in this chat",
  );
  expect(
    (await f.engine.root.entries({}, 100, undefined, context)).items.filter((entry) =>
      entry.kind.startsWith("pi."),
    ),
  ).toEqual(originals.items.filter((entry) => entry.kind.startsWith("pi.")));
  await f.close();
  const reopened = await fixture(database);
  reopened.setTodos([todo(A)]);
  expect((await reopened.doc())?.inputs[String(first.entry)]).toMatchObject({
    pending: false,
    todoId: B,
  });
  expect((await reopened.doc())?.inputs[String(second.entry)]).toMatchObject({
    pending: false,
    todoId: null,
  });
  const replies = (await reopened.page()).parts.filter(
    (part) => part.kind === "text" && part.role === "assistant",
  );
  expect(replies[0]).toMatchObject({ taskTodoId: B });
  expect(replies[1]).toMatchObject({ taskTodoId: null });
  expect(replies[1]).not.toHaveProperty("taskAttributionPending");
  expect(reopened.requests).toHaveLength(0);
  expect(reopened.classify).not.toHaveBeenCalled();
});

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/project")])(
  "attributes shared-list side-chat admission, live snapshot, history and reopen independently (%s)",
  async (parentSessionId) => {
    const f = await fixture();
    await f.send("Startup");
    const parent = await f.doc();
    const reply = (await f.page()).parts.find(
      (part) => part.kind === "text" && part.role === "assistant",
    );
    if (reply?.kind !== "text" || !reply.entryId) throw new Error("Missing branch point");
    const sideChats = createDurableSideChats({
      parentSessionId,
      harness: f.engine.harness,
      root: f.engine.root,
      storage: f.engine.storage,
      sessionFile: "/fixture/chat.sqlite",
      catalog: { getModel: () => durableModel },
      settings: SettingsManager.inMemory(),
      models: () => [],
      fastMode: () => false,
      todoContext: () => "Shared existing list",
    });
    const sessionId = await sideChats.fork(reply.entryId);
    const open = () =>
      sideChats.open({
        sessionId,
        cwd: "/fixture",
        agentDir: "/agent",
        sessionDir: "/sessions",
        requestUi: async () => undefined,
        onEvent: () => {},
      });
    const side = await open();
    try {
      f.setDecision(B);
      await side.prompt("Navigation side topic", "prompt", []);
      const snapshot = await side.snapshot();
      expect(
        snapshot.parts.find(
          (part) =>
            part.kind === "text" && part.role === "user" && part.text === "Navigation side topic",
        ),
      ).toMatchObject({ taskTodoId: B });
      expect(JSON.stringify(snapshot.parts)).not.toContain("cake-todo");
      expect(await f.doc()).toEqual(parent);
    } finally {
      await side.dispose();
    }
    const reopened = await open();
    try {
      expect(
        (await reopened.snapshot()).parts.find(
          (part) =>
            part.kind === "text" && part.role === "user" && part.text === "Navigation side topic",
        ),
      ).toMatchObject({ taskTodoId: B });
      expect(f.classify).not.toHaveBeenCalled();
    } finally {
      await reopened.dispose();
    }
  },
);

it.each(["", " \n\t\n "])(
  "keeps a standalone metadata-only original without a response part (%j)",
  async (whitespace) => {
    const f = await fixture();
    f.setResponse((request) => durableAnswer(metadata(turnIds(request).at(-1)!, A) + whitespace));
    const sent = await f.send("Startup");
    expect(
      (await f.page()).parts.filter((part) => part.kind === "text" && part.role === "assistant"),
    ).toEqual([]);
    expect((await f.doc())?.inputs[String(sent.entry)]).toMatchObject({
      pending: false,
      todoId: A,
    });
    const originals = await f.engine.root.entries({}, 200, undefined, context);
    expect(originals.items.filter((entry) => entry.kind === "pi.assistant")).toHaveLength(1);
  },
);

it("keeps metadata-only provider errors and reasoning visible as their own parts", async () => {
  const f = await fixture();
  const project = await prepareTaskAttribution({
    conversation: f.engine.root,
    harness: f.engine.harness,
    storage: f.engine.storage,
    signal: new AbortController().signal,
    todos: () => [todo(A)],
  });
  const message = {
    ...durableAnswer(metadata(A, A) + " \n", [
      { type: "text" as const, text: metadata(A, A) + " \n" },
      { type: "thinking" as const, thinking: "Checking the request" },
    ]),
    stopReason: "error" as const,
    errorMessage: "Provider disconnected",
  };
  const event = await project({ type: "error", reason: "error", error: message });
  if (event.type !== "error") throw new Error("Expected provider error");
  expect(partsFromMessage(event.error, "failure")).toEqual([
    expect.objectContaining({ kind: "reasoning", text: "Checking the request" }),
    expect.objectContaining({ kind: "notice", tone: "error", detail: "Provider disconnected" }),
  ]);
});

it.each(["", " \n\t\n "])(
  "omits attribution-only response surfaces without deleting originals or tool activity (whitespace=%j)",
  async (whitespace) => {
    const f = await fixture();
    f.setResponse((request, index) =>
      index === 1
        ? durableAnswer("", [
            { type: "text", text: metadata(turnIds(request).at(-1)!, A) + whitespace },
            { type: "toolCall", id: "create", name: "create_task", arguments: {} },
          ])
        : durableAnswer("Complete answer"),
    );
    const result = await f.send("Startup");
    const page = await f.page();
    expect((await f.doc())?.inputs[String(result.entry)]).toMatchObject({
      pending: false,
      todoId: A,
    });
    expect(
      page.parts.filter((part) => part.kind === "text" && part.role === "assistant"),
    ).toMatchObject([{ text: "Complete answer" }]);
    expect(page.parts).toContainEqual(expect.objectContaining({ kind: "tool", state: "success" }));
    const originals = await f.engine.root.entries({}, 200, undefined, context);
    const assistants = originals.items.filter((entry) => entry.kind === "pi.assistant");
    expect(assistants).toHaveLength(2);
    expect(
      assistants.some((entry) =>
        entry.model?.some(
          (message) =>
            message.role === "assistant" &&
            message.content.some((block) => block.type === "text" && block.text === whitespace),
        ),
      ),
    ).toBe(true);
  },
);

it("settles split prefix metadata before returning the first visible character and retains it on abort", async () => {
  const f = await fixture();
  const held = f.hold();
  const s = await f.submit("Startup");
  const req = await held.started;
  const project = await prepareTaskAttribution({
    conversation: f.engine.root,
    harness: f.engine.harness,
    storage: f.engine.storage,
    signal: new AbortController().signal,
    todos: () => [todo(A)],
  });
  const prefix = metadata(turnIds(req).at(-1)!, A);
  const wire = " \n" + prefix + " \nAnswer";
  let raw = "";
  let visible = "";
  for (const char of wire) {
    raw += char;
    const partial = durableAnswer(raw);
    const event = await project({ type: "text_delta", contentIndex: 0, delta: char, partial });
    if (event.type === "text_delta") visible += event.delta;
    expect(JSON.stringify(event)).not.toContain("cake-todo");
    const visibleMessage = event.type === "text_delta" ? event.partial : partial;
    const parts = partsFromMessage(visibleMessage, "live", true);
    const projected = await readDurableOriginalPage(
      f.engine.root,
      undefined,
      undefined,
      undefined,
      undefined,
      (await f.doc())?.inputs,
      undefined,
      { id: "live", message: visibleMessage },
    );
    const reply = projected.parts.findLast(
      (part) => part.kind === "text" && part.role === "assistant",
    );
    if (raw.length > wire.indexOf("Answer"))
      expect(reply).toMatchObject({ taskTodoId: A, status: "streaming" });
    if (raw.length <= wire.indexOf("Answer"))
      expect(parts.filter((part) => part.kind === "text")).toEqual([]);
    else
      expect(parts).toContainEqual(
        expect.objectContaining({
          kind: "text",
          text: " \n \n" + wire.slice(wire.indexOf("Answer"), raw.length),
        }),
      );
    if (raw.length >= wire.indexOf("Answer"))
      expect(Object.values((await f.doc())?.inputs ?? {})[0]).toMatchObject({
        pending: false,
        todoId: A,
      });
  }
  expect(visible).toBe(" \n \nAnswer");
  const interrupted = await project({
    type: "error",
    reason: "aborted",
    error: { ...durableAnswer("Answer<cake-todo>{"), stopReason: "aborted" },
  });
  expect(JSON.stringify(interrupted)).not.toContain("cake-todo");
  expect(Object.values((await f.doc())?.inputs ?? {})[0]).toMatchObject({
    pending: false,
    todoId: A,
  });
  held.finish(req, A);
  await s.wait(context);
});

it.each(["toolUse", "length"] as const)(
  "accepts a complete prefix in a coalesced %s event before forwarding its text",
  async (reason) => {
    const f = await fixture();
    const held = f.hold();
    const submission = await f.submit("Startup");
    const request = await held.started;
    const project = await prepareTaskAttribution({
      conversation: f.engine.root,
      harness: f.engine.harness,
      storage: f.engine.storage,
      signal: new AbortController().signal,
      todos: () => [todo(A)],
    });
    const message = {
      ...durableAnswer(metadata(turnIds(request).at(-1)!, A) + "Visible text"),
      stopReason: reason,
    };
    const event = await project({ type: "done", reason, message });
    expect(JSON.stringify(event)).not.toContain("cake-todo");
    expect(Object.values((await f.doc())?.inputs ?? {})[0]).toMatchObject({
      pending: false,
      todoId: A,
    });
    held.finish(request);
    await submission.wait(context);
  },
);

it("filters character-sized text blocks in all event fields without losing attribution", async () => {
  const f = await fixture();
  const held = f.hold();
  const submission = await f.submit("Startup");
  const request = await held.started;
  const project = await prepareTaskAttribution({
    conversation: f.engine.root,
    harness: f.engine.harness,
    storage: f.engine.storage,
    signal: new AbortController().signal,
    todos: () => [todo(A)],
  });
  const prefix = metadata(turnIds(request).at(-1)!, A);
  const wire = prefix + "Answer";
  let deltas = "";
  for (let length = 1; length <= wire.length; length += 1) {
    const content = Array.from(wire.slice(0, length), (text) => ({ type: "text" as const, text }));
    const partial = durableAnswer("", content);
    const contentIndex = content.length - 1;
    const started = await project({ type: "text_start", contentIndex, partial });
    const delta = await project({
      type: "text_delta",
      contentIndex,
      delta: wire.charAt(length - 1),
      partial,
    });
    const ended = await project({
      type: "text_end",
      contentIndex,
      content: wire.charAt(length - 1),
      partial,
    });
    if (delta.type !== "text_delta" || ended.type !== "text_end") throw new Error("Wrong event");
    deltas += delta.delta;
    expect(ended.content).toBe(delta.delta);
    for (const event of [started, delta, ended]) {
      if (!("partial" in event)) throw new Error("Missing partial");
      expect(
        event.partial.content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join(""),
      ).toBe(wire.slice(prefix.length, length));
    }
    if (length > prefix.length)
      expect(Object.values((await f.doc())?.inputs ?? {})[0]).toMatchObject({
        pending: false,
        todoId: A,
      });
  }
  expect(deltas).toBe("Answer");
  const message = durableAnswer(
    "",
    [...wire].map((text) => ({ type: "text" as const, text })),
  );
  for (const event of [
    await project({ type: "done", reason: "stop", message }),
    await project({
      type: "error",
      reason: "aborted",
      error: { ...message, stopReason: "aborted" },
    }),
  ]) {
    const visible =
      event.type === "done" ? event.message : event.type === "error" ? event.error : undefined;
    expect(
      visible?.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(""),
    ).toBe("Answer");
  }
  held.finish(request, A);
  await submission.wait(context);
});

it("filters raw persisted fragmented metadata after SQLite reopen without modifying originals", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-fragmented-attribution-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "chat.sqlite");
  const f = await fixture(database);
  const prefix = metadata(A, B);
  const message = durableAnswer("", [
    { type: "text", text: prefix.slice(0, 4) },
    { type: "text", text: prefix.slice(4, 23) },
    { type: "text", text: prefix.slice(23) + 'Answer {"keep":true}' },
  ]);
  await f.engine.root.commit(async (tx) => {
    await tx.appendEntry(AssistantEntry, f.engine.root.id, { model: [message] });
  }, context);
  await f.close();
  const reopened = await fixture(database);
  expect((await reopened.page()).parts.filter((part) => part.kind === "text")).toMatchObject([
    { text: 'Answer {"keep":true}' },
  ]);
  const originals = await reopened.engine.root.entries({}, 200, undefined, context);
  expect(originals.items.find((entry) => entry.kind === "pi.assistant")?.model).toEqual([message]);
  expect(reopened.requests).toHaveLength(0);
});

it("filters Side Chat live/history/reopen when a request bypasses attribution processing", async () => {
  const f = await fixture();
  await f.send("Startup");
  const sideChats = createDurableSideChats({
    harness: f.engine.harness,
    root: f.engine.root,
    storage: f.engine.storage,
    sessionFile: "/fixture/chat.sqlite",
    catalog: { getModel: () => durableModel },
    settings: SettingsManager.inMemory(),
    models: () => [],
    fastMode: () => false,
  });
  const sessionId = await sideChats.fork();
  const id = cakeChatSideChatConversationId(sessionId);
  if (id === undefined) throw new Error("Missing fixture fork");
  // SAFETY: the identity parser validates a nonnegative Durable conversation ID.
  const fork = await f.engine.harness.conversation(id as ConversationId, context);
  if (!fork) throw new Error("Missing fixture fork conversation");
  const open = () =>
    sideChats.open({
      sessionId,
      cwd: "/fixture",
      agentDir: "/agent",
      sessionDir: "/sessions",
      requestUi: async () => undefined,
      onEvent: () => {},
    });
  const side = await open();
  const prefix = metadata(A, B);
  const message = durableAnswer("", [
    { type: "text", text: prefix.slice(0, 4) },
    { type: "text", text: prefix.slice(4, 25) },
    { type: "text", text: prefix.slice(25) + 'Side answer {"keep":true}' },
  ]);
  try {
    const held = f.hold();
    // No cake-input-presentation target: exercises the confirmed provider bypass
    // in this isolated fixture, not a human Side Chat in the running application.
    const submission = await fork.submit({ type: "input", content: "Fixture input" }, context);
    await held.started;
    held.stream.push({ type: "start", partial: message });
    await vi.waitFor(async () => {
      const snapshot = await side.snapshot();
      expect(snapshot.parts).toContainEqual(
        expect.objectContaining({ text: 'Side answer {"keep":true}', status: "streaming" }),
      );
      expect(JSON.stringify(snapshot.parts)).not.toContain("cake-todo");
    });
    held.stream.push({ type: "done", reason: "stop", message });
    await submission.wait(context);
    expect(JSON.stringify((await side.snapshot()).parts)).not.toContain("cake-todo");
    expect(JSON.stringify((await readDurableOriginalPage(fork)).parts)).not.toContain("cake-todo");
    const originals = await fork.entries({}, 200, undefined, context);
    expect(originals.items.some((entry) => JSON.stringify(entry.model).includes("cake-todo"))).toBe(
      true,
    );
  } finally {
    await side.dispose();
  }
  const reopened = await open();
  try {
    expect((await reopened.snapshot()).parts).toContainEqual(
      expect.objectContaining({ text: 'Side answer {"keep":true}' }),
    );
    expect(JSON.stringify((await reopened.snapshot()).parts)).not.toContain("cake-todo");
  } finally {
    await reopened.dispose();
  }
});

it("files a message before forwarding unlabelled prose, and ignores a label later in that same text", async () => {
  const f = await fixture();
  await f.send("Startup");
  const held = f.hold();
  const submission = await f.submit("An unrelated topic");
  const request = await held.started;
  const project = await prepareTaskAttribution({
    conversation: f.engine.root,
    harness: f.engine.harness,
    storage: f.engine.storage,
    signal: new AbortController().signal,
    todos: () => [todo(A), todo(B)],
    topicMemory: true,
  });
  const event = await project({
    type: "text_delta",
    contentIndex: 0,
    delta: "Answer without a prefix",
    partial: durableAnswer("Answer without a prefix"),
  });
  expect(event.type === "text_delta" && event.delta).toBe("Answer without a prefix");
  expect(
    (await f.page()).parts.findLast((part) => part.kind === "text" && part.role === "user"),
  ).toMatchObject({ taskTodoId: null });
  const settled = await f.doc();
  const own = `topic-${Object.keys(settled!.inputs).at(-1)}`;
  expect(Object.values(settled!.inputs).at(-1)).toMatchObject({ recallTopic: own });
  expect(settled!.recallTopics![own]).toMatchObject({ title: "Untitled topic", state: "active" });
  await project({
    type: "done",
    reason: "stop",
    message: durableAnswer(metadata(turnIds(request).at(-1)!, B) + "Late replacement"),
  });
  expect(await f.doc()).toEqual(settled);
  held.stream.push({ type: "done", reason: "stop", message: durableAnswer("Answer") });
  await submission.wait(context);
  expect((await f.doc())!.inputs).toEqual(settled!.inputs);
});

it("streams unlabelled text immediately, takes the label from a later round, and never from a trailer", async () => {
  const f = await fixture();
  f.setResponse((request, index) =>
    index === 1
      ? durableAnswer("", [
          { type: "text", text: "Starting without metadata" },
          { type: "toolCall", id: "create", name: "create_task", arguments: {} },
        ])
      : durableAnswer(metadata(turnIds(request).at(-1)!, B) + "Late assignment"),
  );
  const sent = await f.send("Navigation");
  expect((await f.doc())?.inputs[String(sent.entry)]).toMatchObject({
    pending: false,
    todoId: B,
    topicTitle: "Improve navigation",
    responseStarted: true,
  });
  // The waiting topic is gone from the directory, not left behind empty.
  expect(Object.values((await f.doc())!.recallTopics!)).toEqual([
    expect.objectContaining({ mergedInto: B, state: "resolved" }),
  ]);
  expect(JSON.stringify((await f.page()).parts)).toContain("Starting without metadata");
  expect(JSON.stringify((await f.page()).parts)).toContain("Late assignment");

  f.setResponse((request) =>
    durableAnswer("Unrelated answer" + metadata(turnIds(request).at(-1)!, A)),
  );
  const trailer = await f.send("Other topic");
  expect((await f.doc())?.inputs[String(trailer.entry)]).toMatchObject({
    pending: false,
    todoId: null,
    responseStarted: true,
  });
});

it.each([false, true])(
  "keeps a complete early label, or gives an unlabelled message its own topic, across abort and SQLite reopen (complete=%s)",
  async (complete) => {
    const directory = await mkdtemp(join(tmpdir(), "cake-early-attribution-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const database = join(directory, "chat.sqlite");
    const f = await fixture(database);
    await f.send("Historical detail ".repeat(2000));
    f.setContextLimit(6000);
    const held = f.hold();
    const s = await f.submit("Startup");
    const request = await held.started;
    const stopped = new AbortController();
    const project = await prepareTaskAttribution({
      conversation: f.engine.root,
      harness: f.engine.harness,
      storage: f.engine.storage,
      signal: stopped.signal,
      todos: () => [todo(A)],
    });
    const text = complete ? metadata(turnIds(request).at(-1)!, A) : '<cake-todo>{"turnId":';
    const event = await project({
      type: "text_delta",
      contentIndex: 0,
      delta: text,
      partial: durableAnswer(text),
    });
    if (event.type !== "text_delta") throw new Error("Expected text delta");
    expect(event.delta).toBe("");
    stopped.abort();
    held.stream.push({
      type: "error",
      reason: "aborted",
      error: {
        ...durableAnswer(text + (complete ? "Interrupted answer" : "")),
        stopReason: "aborted",
      },
    });
    const entry = Object.keys((await f.doc())?.inputs ?? {}).at(-1);
    if (!entry) throw new Error("Missing original input");
    await s.wait(context);
    await f.close();
    const reopened = await fixture(database);
    // A reply stopped before any text is filed in the background, never left without a home.
    await vi.waitFor(async () =>
      expect((await reopened.doc())?.inputs[entry]).toMatchObject(
        complete
          ? { pending: false, todoId: A }
          : { pending: false, todoId: null, recallTopic: `topic-${entry}` },
      ),
    );
    expect(reopened.requests).toHaveLength(0);
    expect(JSON.stringify((await reopened.page()).parts)).not.toContain("cake-todo");
    if (complete) {
      reopened.setDecision(B);
      await reopened.send("New human topic");
      const parts = (await reopened.page()).parts;
      expect(
        parts.find((part) => part.kind === "text" && part.text === "Interrupted answer"),
      ).toMatchObject({ taskTodoId: A });
      expect(
        parts.findLast((part) => part.kind === "text" && part.role === "assistant"),
      ).toMatchObject({ taskTodoId: B });
    }
  },
);

it("rejects a late result after its run was stopped", async () => {
  const f = await fixture();
  const held = f.hold();
  const s = await f.submit("Startup");
  const request = await held.started;
  const stopped = new AbortController();
  const project = await prepareTaskAttribution({
    conversation: f.engine.root,
    harness: f.engine.harness,
    storage: f.engine.storage,
    signal: stopped.signal,
    todos: () => [todo(A)],
  });
  const live = await f.engine.harness.snapshot(LiveDoc, f.engine.root.id, context);
  expect(live?.run).toBeDefined();
  stopped.abort();
  await project({
    type: "done",
    reason: "stop",
    message: durableAnswer(metadata(turnIds(request).at(-1)!, A)),
  });
  expect(Object.values((await f.doc())?.inputs ?? {})[0]).toMatchObject({ pending: true });
  // Also reject replay after the real request has settled and its run is gone.
  f.setDecision(undefined);
  held.stream.push({ type: "done", reason: "stop", message: durableAnswer("No decision") });
  await s.wait(context);
  await project({
    type: "done",
    reason: "stop",
    message: durableAnswer(metadata(turnIds(request).at(-1)!, A)),
  });
  expect(Object.values((await f.doc())?.inputs ?? {})[0]).toMatchObject({
    pending: false,
    todoId: null,
    responseStarted: true,
  });
});

it.each([A, null])(
  "keeps original-turn identity through an engine memory reset, streaming and SQLite reopen (%s)",
  async (decision) => {
    const directory = await mkdtemp(join(tmpdir(), "cake-reset-attribution-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const database = join(directory, "chat.sqlite");
    const f = await fixture(database);
    f.setDecision(B);
    await f.send("Historical detail ".repeat(2000));
    f.setContextLimit(6000);
    const held = f.hold();
    const submission = await f.submit("Current human question");
    const request = await held.started;
    const originals = (await f.engine.root.entries({}, 200, undefined, context)).items;
    const reset = originals.find((entry) => entry.kind === "pi.reset");
    // This record is produced by the engine, not a synthetic ordinary-input fixture.
    expect(reset?.model?.filter((message) => message.role === "user")).toHaveLength(2);
    expect(JSON.stringify(reset?.model)).toContain("<current-time>");
    expect(JSON.stringify(reset?.model)).toContain("Current human question");
    expect(JSON.stringify(reset?.model)).toContain("cake-input-presentation");
    const readLive = async () =>
      readDurableOriginalPage(
        f.engine.root,
        undefined,
        undefined,
        undefined,
        undefined,
        (await f.doc())?.inputs,
        undefined,
        { id: "live-reset-answer", message: durableAnswer("Streaming reset answer") },
      );
    expect((await readLive()).parts.at(-1)).toMatchObject({
      taskAttributionPending: true,
      status: "streaming",
    });
    const project = await prepareTaskAttribution({
      conversation: f.engine.root,
      harness: f.engine.harness,
      storage: f.engine.storage,
      signal: new AbortController().signal,
      todos: () => [todo(A), todo(B)],
    });
    const text = metadata(turnIds(request).at(-1)!, decision) + "Streaming reset answer";
    await project({
      type: "text_delta",
      contentIndex: 0,
      delta: text,
      partial: durableAnswer(text),
    });
    const live = (await readLive()).parts.at(-1);
    // Capture while the run is active, then settle before asserting so failure closes cleanly.
    held.finish(request, decision);
    await submission.wait(context);
    expect(live).toMatchObject({ taskTodoId: decision, status: "streaming" });
    expect(live).not.toHaveProperty("taskAttributionPending");
    expect((await f.page()).parts.findLast((part) => part.kind === "text")).toMatchObject({
      text: "Held answer",
      taskTodoId: decision,
    });
    await f.engine.root.commit(async (tx) => {
      for (let i = 0; i < 205; i += 1)
        await tx.appendEntry(f.engine.root.id, { kind: "cake.context", data: {} });
      await tx.appendEntry(AssistantEntry, f.engine.root.id, {
        model: [durableAnswer("Later original final")],
      });
    }, context);
    await f.close();
    const reopened = await fixture(database);
    const newest = await reopened.page();
    // Invisible bookkeeping does not split one page of originals on reopen.
    expect(newest.cursor).toBeUndefined();
    for (const text of ["Current human question", "Held answer", "Later original final"]) {
      const part = newest.parts.find((part) => part.kind === "text" && part.text === text);
      expect(part).toMatchObject({ taskTodoId: decision });
      expect(part).not.toHaveProperty("taskAttributionPending");
    }
    expect(reopened.requests).toHaveLength(0);
  },
);

it.each([
  { pending: false, todoId: A },
  { pending: false, todoId: null },
  { pending: true, todoId: null },
])(
  "scans past reset/control model inputs across history pages without crossing original inputs (%j)",
  async (identity) => {
    const f = await fixture();
    const sent = await f.send("Original human");
    await f.engine.root.commit(async (tx) => {
      (await tx.doc(TaskAttributionDoc, f.engine.root.id)).inputs[String(sent.entry)] = identity;
      const original = await tx.entry(sent.entry);
      // Engine-shaped reset: summary user input followed by the copied current input.
      // Both carry model inputs, but neither is a new original human turn.
      for (let i = 0; i < 205; i += 1)
        await tx.appendEntry(ResetEntry, f.engine.root.id, {
          head: "self",
          model: [
            { role: "user", content: "Summary <current-time>now</current-time>", timestamp: 2000 },
            ...(original?.model ?? []),
          ],
        });
      await tx.appendEntry(f.engine.root.id, {
        kind: "cake.control",
        model: [{ role: "user", content: "Control-only model input", timestamp: 2000 }],
      });
      // Force a boundary in original history, with the resets between pages.
      for (let i = 0; i < 200; i++)
        await tx.appendEntry(AssistantEntry, f.engine.root.id, {
          model: [durableAnswer(`Answer after resets ${i}`)],
        });
    }, context);
    const expected = identity.pending
      ? { taskAttributionPending: true }
      : { taskTodoId: identity.todoId };
    const newest = await f.page();
    expect(newest.parts.find((part) => part.kind === "text")).toMatchObject({
      text: "Answer after resets 0",
      ...expected,
    });
    expect(newest.parts).toHaveLength(200);
    expect(newest.cursor).toBeDefined();
    const earlier = await readDurableOriginalPage(
      f.engine.root,
      newest.cursor,
      undefined,
      undefined,
      undefined,
      (await f.doc())?.inputs,
    );
    expect(
      earlier.parts.find((part) => part.kind === "text" && part.role === "assistant"),
    ).toMatchObject(expected);
    expect(f.requests).toHaveLength(1);
  },
);

it("includes every reply across an original-history page edge without replay or manual source links", async () => {
  const f = await fixture();
  const sent = await f.send("Startup");
  await f.engine.root.commit(async (tx) => {
    for (let i = 0; i < 205; i += 1)
      await tx.appendEntry(AssistantEntry, f.engine.root.id, {
        model: [{ ...durableAnswer("Continuation " + i), timestamp: 1000 + i }],
      });
  }, context);
  const attributions = (await f.doc())?.inputs;
  const newest = await readDurableOriginalPage(
    f.engine.root,
    undefined,
    undefined,
    undefined,
    undefined,
    attributions,
  );
  expect(newest.cursor).toBeDefined();
  expect(newest.parts.filter((part) => part.kind === "text")).toHaveLength(200);
  expect(
    newest.parts.filter((part) => part.kind === "text").every((part) => part.taskTodoId === A),
  ).toBe(true);
  const earlier = await readDurableOriginalPage(
    f.engine.root,
    newest.cursor,
    undefined,
    undefined,
    undefined,
    attributions,
  );
  expect(earlier.parts).toContainEqual(
    expect.objectContaining({ entryId: String(sent.entry), taskTodoId: A }),
  );
  expect(
    earlier.parts
      .filter((part) => part.kind === "text" && part.role === "assistant")
      .every((part) => part.kind === "text" && part.taskTodoId === A),
  ).toBe(true);
  expect(f.requests).toHaveLength(1);
  expect(f.classify).not.toHaveBeenCalled();
});

it("bounds reply identity at new human, incoming report, automatic, pending and null inputs, never source cards", async () => {
  const f = await fixture();
  await f.send("Startup");
  await f.engine.root.commit(async (tx) => {
    let currentInput = "Startup";
    const appendInput = async (
      text: string,
      attribution?: { pending: boolean; todoId: string | null },
    ) => {
      const entry = await tx.appendEntry(UserEntry, f.engine.root.id, {
        model: [{ role: "user", content: text, timestamp: 2000 }],
      });
      if (attribution)
        (await tx.doc(TaskAttributionDoc, f.engine.root.id)).inputs[String(entry.id)] = attribution;
      currentInput = text;
    };
    const appendReply = async (text: string) => {
      // More than one scan page of context copies must not hide the genuine
      // automatic/report/human boundary from the backwards attribution lookup.
      for (let i = 0; i < 205; i += 1)
        await tx.appendEntry(ResetEntry, f.engine.root.id, {
          head: "self",
          model: [
            { role: "user", content: "Summary", timestamp: 2000 },
            { role: "user", content: currentInput, timestamp: 2000 },
          ],
        });
      return tx.appendEntry(AssistantEntry, f.engine.root.id, {
        model: [durableAnswer(text)],
      });
    };
    await appendReply("Second block in same answer");
    await tx.appendEntry(f.engine.root.id, {
      kind: "cake.source-card",
      data: { title: "Unrelated source" },
    });
    await appendReply("Answer after display-only source card");
    const crossSession = {
      version: 1,
      messageId: A,
      threadId: A,
      sequence: 1,
      expectsResponse: false,
      sender: { sessionId: "worker", title: "Worker", kind: "project-session" },
    };
    await appendInput(
      "<cake-session-message>" +
        JSON.stringify(crossSession) +
        "</cake-session-message>\nWorker findings",
    );
    await appendReply("Reply to incoming worker");
    await appendInput(
      durableInputText("Timer", [], false, false, undefined, undefined, {
        _tag: "UpdateBatch",
        notices: [],
      }),
    );
    await appendReply("Reply to automatic input");
    await appendInput(
      durableInputText("Research findings", [], false, false, {
        handleId: A,
        task: "Research",
        status: "complete",
        fastMode: false,
        resolvedModel: {
          requested: "current",
          source: "current",
          provider: "fixture",
          modelId: "fixture",
          thinkingLevel: "off",
          fallbacks: [],
        },
      }),
    );
    await appendReply("Reply to subagent report");
    await appendInput("Unmatched human", { pending: false, todoId: null });
    await appendReply("Unmatched answer");
    await appendInput("Unsettled human", { pending: true, todoId: null });
    await appendReply("Pending answer");
    await appendInput("Switch to navigation", { pending: false, todoId: B });
    await appendReply("Navigation answer");
    await appendInput("Legacy untagged human");
    await appendReply("Legacy untagged answer");
  }, context);
  const parts = [];
  let cursor: string | undefined;
  do {
    const page = await readDurableOriginalPage(
      f.engine.root,
      cursor,
      undefined,
      undefined,
      undefined,
      (await f.doc())?.inputs,
    );
    parts.push(...page.parts);
    cursor = page.cursor;
  } while (cursor !== undefined);
  for (const text of ["Second block in same answer", "Answer after display-only source card"])
    expect(parts.find((part) => part.kind === "text" && part.text === text)).toMatchObject({
      taskTodoId: A,
    });
  for (const text of [
    "Reply to incoming worker",
    "Reply to automatic input",
    "Reply to subagent report",
    "Legacy untagged answer",
  ]) {
    const part = parts.find((part) => part.kind === "text" && part.text === text);
    expect(part).not.toHaveProperty("taskTodoId");
    expect(part).not.toHaveProperty("taskAttributionPending");
  }
  expect(
    parts.find((part) => part.kind === "text" && part.text === "Unmatched answer"),
  ).toMatchObject({ taskTodoId: null });
  expect(
    parts.find((part) => part.kind === "text" && part.text === "Pending answer"),
  ).toMatchObject({ taskAttributionPending: true });
  expect(
    parts.find((part) => part.kind === "text" && part.text === "Navigation answer"),
  ).toMatchObject({ taskTodoId: B });
});
