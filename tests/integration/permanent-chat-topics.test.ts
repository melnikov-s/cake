import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type Provider,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { ManagedRuntime } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectTopicBrowseRequest } from "../../src/contracts/cake-chats/project-topic-browse";
import { messageReference } from "../../src/contracts/conversations/message-reference";
import type { UiPart } from "../../src/contracts/conversations/session-contract";
import type { JsonObject } from "../../src/contracts/serialization/json-contract";
import type { ProjectTodo } from "../../src/contracts/projects/project-todos";
import { createProjectChatScrollNavigator } from "../../src/renderer/lib/project-chat-scroll-navigator";
import { projectChatPassages } from "../../src/renderer/lib/transcript-task-sections";
import { groupTranscriptParts } from "../../src/utils/chat-transcript-items";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import {
  configureCakeSessionRuntime,
  createCoordinatorRuntime,
} from "../../src/layers/CakeOperations";
import type { CakeSessionRuntimeSetup } from "../../src/services/integrations/CakeSessionRuntimes";
import {
  CakeChatDurable,
  makeCakeChatDurableLive,
} from "../../src/services/pi-durable/CakeChatDurable";
import type {
  TopicLabelAnswer,
  TopicLabelRequest,
} from "../../src/contracts/cake-chats/topic-label";
import { durableAnswer, durableModel } from "../fixtures/durable-chat";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { estimateMessageTokens } from "@earendil-works/pi-durable-ai/utils/estimate";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { durableContextBreakdown } from "../../src/services/pi-durable/durable-context-policy";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

type Block = AssistantMessage["content"][number];
type Round = string | Block[];

const openTodo = (id: string, title: string): ProjectTodo => ({
  id,
  title,
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
});
const say = (text: string): Block => ({ type: "text", text });
const call = (name: string, args: JsonObject, id = name): Block => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});
/** `TURN` is replaced by the exact marker the provider received for the newest input. */
const label = (fields: Record<string, unknown> = {}) =>
  `<cake-todo>${JSON.stringify({ turnId: "TURN", todoId: null, ...fields })}</cake-todo>`;
const starts = (topicTitle: string) => label({ newTopic: true, topicTitle });

const latestTurn = (messages: Context["messages"]) => {
  const id = [...JSON.stringify(messages).matchAll(/<cake-turn id=\\"([0-9a-f-]+)\\"\/>/g)].at(
    -1,
  )?.[1];
  if (!id) throw new Error("The provider did not receive a turn marker");
  return id;
};
const resultText = (messages: Context["messages"], id: string) => {
  const result = messages.findLast(
    (message) => message.role === "toolResult" && message.toolCallId === id,
  );
  if (result?.role !== "toolResult") throw new Error(`No result for ${id}`);
  return result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
};

const requestTokens = (request: Context) =>
  request.messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);

/** A real permanent chat on SQLite. Only the model provider is scripted. */
async function fixture(
  setup: Partial<CakeSessionRuntimeSetup> = {},
  { measured = false }: { measured?: boolean } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "cake-topics-live-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const agentDir = join(directory, "agent");
  await mkdir(agentDir, { recursive: true });
  const models = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(agentDir, "models-store.json"),
  });
  const provider = models.getProvider("openai");
  if (!provider) throw new Error("Missing fixture provider");
  const model = { ...durableModel, provider: "openai" };
  const requests: Context[] = [];
  let rounds: Round[] = [];
  let holding = false;
  const streamSimple: Provider["streamSimple"] = (selected, request, options) => {
    requests.push(structuredClone(request));
    const round = rounds.shift() ?? "Done.";
    const turn = () => latestTurn(request.messages);
    const content: Block[] = JSON.parse(
      JSON.stringify(typeof round === "string" ? [say(round)] : round).replaceAll("TURN", () =>
        turn(),
      ),
    );
    const message = {
      ...durableAnswer("", content),
      api: selected.api,
      provider: selected.provider,
      model: selected.id,
      timestamp: Date.now(),
    };
    if (measured) {
      // As real providers do: each reply reports the size of the whole request it answered.
      const input = requestTokens(request);
      message.usage = { ...message.usage, input, totalTokens: input };
    }
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: "start", partial: holding ? { ...message, content: [] } : message });
      if (holding) {
        options?.signal?.addEventListener("abort", () =>
          stream.push({
            type: "error",
            reason: "aborted",
            error: { ...message, content: [], stopReason: "aborted" },
          }),
        );
        return;
      }
      stream.push({
        type: "done",
        reason: message.stopReason === "toolUse" ? "toolUse" : "stop",
        message,
      });
    });
    return stream;
  };
  models.registerNativeProvider({
    ...provider,
    getModels: () => [model],
    getAllModels: () => [model],
    streamSimple,
    stream: (selected, request, options) =>
      streamSimple(selected, request, { signal: options?.signal }),
  });
  await models.setRuntimeApiKey("openai", "fixture-key");
  vi.spyOn(ModelRuntime, "create").mockResolvedValue(models);
  const services = ManagedRuntime.make(
    makeCakeChatDurableLive(createCoordinatorRuntime, configureCakeSessionRuntime),
  );
  cleanup.push(() => services.dispose());
  const service = await services.runPromise(CakeChatDurable);
  let todos: ProjectTodo[] = [];
  const open = async () => {
    const runtime = await services.runPromise(
      service.createRuntime({
        cwd: directory,
        agentDir,
        sessionDir: join(directory, "project-chat"),
        sessionId: projectChatSessionId(directory),
        requestUi: async () => undefined,
        globalControl: { tools: [], invoke: async () => ({}) },
        modelPresets: () => ({
          presets: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              name: "Fixture",
              provider: "openai",
              modelId: "fixture",
              thinkingLevel: "off",
              fastMode: false,
            },
          ],
          defaultPresetId: "00000000-0000-4000-8000-000000000001",
        }),
        cakeChatPreferences: () => ({ instructions: "" }),
        cakeChatTodos: () => todos,
        createTopicTodo: async (title, turnId) => {
          const id = turnId ?? crypto.randomUUID();
          todos = [...todos, openTodo(id, title)];
          return id;
        },
        onEvent: () => {},
        ...setup,
      }),
    );
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      await runtime.dispose();
    };
    cleanup.push(close);
    return { runtime, close };
  };
  let chat = await open();
  const parts = async () => (await chat.runtime.snapshot()).parts;
  const messageNamed = async (text: string) => {
    const part = (await parts()).find(
      (item): item is Extract<UiPart, { kind: "text" }> =>
        item.kind === "text" && item.role === "user" && item.text === text,
    );
    if (!part?.entryId) throw new Error(`No message: ${text}`);
    return part;
  };
  return {
    requests,
    get runtime() {
      return chat.runtime;
    },
    todos: () => todos,
    setTodos: (items: ProjectTodo[]) => {
      todos = items;
    },
    /** Sends one message and scripts the provider rounds that answer it. */
    async send(text: string, ...answer: Round[]) {
      rounds = answer;
      await chat.runtime.prompt(text, "prompt", []);
      return (await messageNamed(text)).entryId!;
    },
    /** The same, for a message the composer sends with quotes or reply targets. */
    async sendWith(
      text: string,
      { quote, selectedTodoId }: { quote?: string; selectedTodoId?: string | null },
      ...answer: Round[]
    ) {
      rounds = answer;
      await chat.runtime.prompt(
        text,
        "prompt",
        quote
          ? [
              {
                kind: "annotation",
                annotations: [
                  {
                    id: crypto.randomUUID(),
                    messageId: "entry-1-text",
                    selectedText: quote,
                    startOffset: 0,
                    endOffset: quote.length,
                    contextBefore: "",
                    contextAfter: "",
                  },
                ],
              },
            ]
          : [],
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        selectedTodoId === undefined
          ? undefined
          : { _tag: "UserWithReminders", text, userText: text, notices: [], selectedTodoId },
      );
      return (await messageNamed(text)).entryId!;
    },
    /** The provider accepts the message and says nothing until it is stopped. */
    async hold(text: string) {
      holding = true;
      const count = requests.length;
      const turn = chat.runtime.prompt(text, "prompt", []).catch(() => undefined);
      await vi.waitFor(() => expect(requests.length).toBeGreaterThan(count));
      return {
        message: await messageNamed(text),
        async stop() {
          await chat.runtime.abort();
          await turn;
          holding = false;
        },
      };
    },
    parts,
    /** Every heading and navigator label the chat can show, in order. */
    async headings() {
      const items = groupTranscriptParts(await parts());
      let index = await chat.runtime.projectChatSections!();
      while (!index.facts) index = await chat.runtime.projectChatSections!();
      return {
        transcript: projectChatPassages(items, false).flatMap((section) =>
          section.start ? [section.title ?? section.fallbackTitle] : [],
        ),
        navigator: createProjectChatScrollNavigator(index.facts, new Map()).marks.map(
          ({ title }) => title,
        ),
      };
    },
    messageNamed,
    result: (id: string) => resultText(requests.at(-1)!.messages, id),
    async topics(state: "active" | "resolved" = "active") {
      const listed = await chat.runtime.inspectSession({
        kind: "topic-memory",
        topicMemory: ProjectTopicBrowseRequest.make({ _tag: "List", state }),
      });
      return listed as unknown as {
        current: { id: string; title: string } | null;
        topics: { id: string; title: string }[];
      };
    },
    /** Exact user messages filed in one topic, in transcript order. */
    async messagesIn(topicId: string) {
      const history = (await chat.runtime.inspectSession({
        kind: "topic-memory",
        topicMemory: ProjectTopicBrowseRequest.make({ _tag: "History", topicId }),
      })) as unknown as { passages: { role: string; text: string }[] };
      return history.passages.flatMap(({ role, text }) => (role === "user" ? [text] : []));
    },
    async restart() {
      await chat.close();
      chat = await open();
    },
  };
}

it("keeps an unlabelled new subject and its follow-up out of the previous topic, and promotable", async () => {
  const f = await fixture();
  // Entries 14071 → 14096 → 14156 of the reported Project Chat, in shape.
  const link = await f.send(
    "Make the cloud marker a link",
    [
      say(starts("Link cloud sessions to their web page")),
      call("cake", {
        command: "todos.promote-topic",
        input: { turnId: "TURN", target: { title: "Link cloud sessions to their web page" } },
      }),
    ],
    "Both are underway.",
  );
  const linkTopic = `topic-${link}`;
  const tracked = f.todos()[0]!;
  expect(f.result("cake")).toContain(tracked.id);

  await f.send(
    "How do we decide what belongs to which topic?",
    [
      say("I'll look up our earlier discussion of this."),
      call("topics_search", { query: "topic" }),
    ],
    "After you send the message, but before you see the reply.",
  );
  await f.send("No, only open topics count", label() + "Yes, that is the right trade-off.");
  expect(await f.messagesIn(linkTopic)).toEqual(["Make the cloud marker a link"]);

  await f.send(
    "Build that",
    [
      say(label()),
      call("cake", {
        command: "todos.promote-topic",
        input: { turnId: "TURN", target: { title: "Make topics behave like to-dos" } },
      }),
    ],
    "Started.",
  );
  expect(f.result("cake")).not.toContain("reaches existing to-do");
  expect(JSON.parse(f.result("cake"))).toMatchObject({ turns: 3 });
  expect(f.todos()).toHaveLength(2);
});

/** A stand-in for the small naming call. Counts and records what it was asked. */
const naming = (
  answer: (request: TopicLabelRequest) => TopicLabelAnswer | Promise<TopicLabelAnswer>,
) => vi.fn(async (request: TopicLabelRequest) => answer(request));

it("starts a new topic instead of joining a closed one, whatever the label says", async () => {
  const labelTopic = naming(() => ({ title: "Unused" }));
  const f = await fixture({ labelTopic });
  const first = await f.send("Which port?", starts("Cobalt routing") + "4417.");
  const topic = `topic-${first}`;
  await f.runtime.setTopicState!({ topicId: topic, state: "resolved" });

  // The three ways a label can point back at it: by ID, by ID with a title, as "same subject".
  const byId = await f.send("Back to ports", label({ recallTopicId: topic }) + "Sure.");
  await f.runtime.setTopicState!({ topicId: `topic-${byId}`, state: "resolved" });
  const followUp = await f.send("And the other one?", label() + "5518.");
  const titled = await f.send(
    "Ports once more",
    label({ newTopic: true, topicTitle: "Cobalt port change", recallTopicId: topic }) + "Yes.",
  );

  expect(await f.messagesIn(topic)).toEqual(["Which port?"]);
  expect(await f.messagesIn(`topic-${byId}`)).toEqual(["Back to ports"]);
  const open = await f.topics("active");
  expect([open.current, ...open.topics]).toEqual([
    { id: `topic-${titled}`, title: "Cobalt port change", state: "active" },
    { id: `topic-${followUp}`, title: "Cobalt routing", state: "active" },
  ]);
  expect((await f.topics("resolved")).topics.map(({ id }) => id)).toEqual([`topic-${byId}`, topic]);
  expect(labelTopic).not.toHaveBeenCalled();
});

it("tells the model about open topics only, and about a topic closed since", async () => {
  const f = await fixture();
  const first = await f.send("Which port?", starts("Cobalt routing") + "4417.");
  await f.runtime.setTopicState!({ topicId: `topic-${first}`, state: "resolved" });
  await f.send("Toolbar layout", starts("Toolbar layout") + "Left.");
  await f.runtime.compact();
  await f.send("Continue", label() + "Done.");
  const context = JSON.stringify(f.requests.at(-1)!.messages);
  expect(context).toContain("Toolbar layout");
  expect(context).not.toContain("Cobalt routing");
});

it.each([
  ["before replying", false],
  ["after a label naming the closed topic was refused", true],
])("files the message in a topic the user explicitly reopens, %s", async (_when, labelFirst) => {
  const labelTopic = naming(() => ({ title: "Unused" }));
  const f = await fixture({ labelTopic });
  const topic = `topic-${await f.send("Which port?", starts("Cobalt routing") + "4417.")}`;
  await f.runtime.setTopicState!({ topicId: topic, state: "resolved" });
  await f.send("Toolbar", starts("Toolbar layout") + "Left.");
  const reopen = call("topic_set_state", { topicId: topic, state: "active" });
  await f.send(
    "Reopen the port topic",
    labelFirst ? [say(label({ recallTopicId: topic }) + "Reopening it."), reopen] : [reopen],
    labelFirst ? "Reopened." : label({ recallTopicId: topic }) + "Reopened.",
  );
  await f.send("Use 5518", label() + "Noted.");
  expect(await f.messagesIn(topic)).toEqual(["Which port?", "Reopen the port topic", "Use 5518"]);
  expect((await f.topics("active")).topics.map(({ title }) => title)).toEqual(["Toolbar layout"]);
  expect((await f.topics("resolved")).topics).toEqual([]);
  expect(labelTopic).not.toHaveBeenCalled();
});

it("closes the topic a message is about without the reply opening it again", async () => {
  const f = await fixture();
  const topic = `topic-${await f.send("Which port?", starts("Cobalt routing") + "4417.")}`;
  await f.send(
    "Close this topic",
    [call("topic_set_state", { topicId: topic, state: "resolved" })],
    label() + "Closed.",
  );
  expect(await f.messagesIn(topic)).toEqual(["Which port?", "Close this topic"]);
  expect(await f.topics("active")).toMatchObject({ current: null, topics: [] });
});

it("lets an explicit link add an older original to a closed topic, but never a new message", async () => {
  const f = await fixture();
  const aside = await f.send("Cobalt is also a colour", starts("Colour names") + "Yes.");
  const closed = `topic-${await f.send("Which port?", starts("Cobalt routing") + "4417.")}`;
  await f.runtime.setTopicState!({ topicId: closed, state: "resolved" });
  const ref = (entry: string) => messageReference(f.runtime.sessionId, entry);
  const link = (entry: string, id: string) =>
    call("topic_link", { topicId: closed, ref: ref(entry) }, id);
  const later = await f.send("One more port question", starts("Another question") + "Sure.");
  await f.send(
    "Put both in the port topic",
    [say(label()), link(aside, "older"), link(later, "newer")],
    "Only the older one.",
  );
  expect(f.result("older")).toContain(ref(aside));
  expect(f.result("newer")).toContain("closed and takes no new messages");
  expect(await f.messagesIn(closed)).toEqual(["Cobalt is also a colour", "Which port?"]);
});

it("filters listing and search by open or closed without reopening or filing anything", async () => {
  const f = await fixture();
  const closed = `topic-${await f.send("Cobalt port?", starts("Cobalt routing") + "Cobalt is 4417.")}`;
  await f.runtime.setTopicState!({ topicId: closed, state: "resolved" });
  const open = `topic-${await f.send("Cobalt colour?", starts("Cobalt palette") + "Cobalt is blue.")}`;
  await f.send(
    "Look both up",
    [
      say(label()),
      call("topics_list", { state: "active" }, "list-open"),
      call("topics_list", { state: "resolved" }, "list-closed"),
      call("topics_search", { query: "cobalt" }, "search-any"),
      call("topics_search", { query: "cobalt", state: "active" }, "search-open"),
      call("topics_search", { query: "cobalt", state: "resolved" }, "search-closed"),
      call("topics_search", { query: "cobalt", state: "active", topicId: closed }, "search-none"),
      call("topic_history", { topicId: closed }, "read-closed"),
    ],
    "Compared.",
  );
  const listed = (id: string) =>
    JSON.parse(f.result(id)).topics.map((topic: { id: string }) => topic.id);
  const found = (id: string): string[][] =>
    JSON.parse(f.result(id)).passages.map((passage: { topicIds: string[] }) => passage.topicIds);
  expect(listed("list-open")).toEqual([open]);
  expect(listed("list-closed")).toEqual([closed]);
  expect(new Set(found("search-any").flat())).toEqual(new Set([open, closed]));
  expect(new Set(found("search-open").flat())).toEqual(new Set([open]));
  expect(new Set(found("search-closed").flat())).toEqual(new Set([closed]));
  expect(found("search-none")).toEqual([]);
  expect(JSON.parse(f.result("read-closed")).topic).toMatchObject({ state: "resolved" });
  expect(await f.messagesIn(closed)).toEqual(["Cobalt port?"]);
  expect(await f.messagesIn(open)).toEqual(["Cobalt colour?", "Look both up"]);
});

const DONE = "00000000-0000-4000-8000-00000000000d";
const OPEN = "00000000-0000-4000-8000-00000000000e";
it.each([
  ["missing", ""],
  ["malformed", '<cake-todo>{"turnId":"TURN","todoId":</cake-todo>'],
  ["for another turn", label().replace("TURN", OPEN)],
  ["duplicated", label() + label()],
  ["naming a finished to-do", label({ todoId: DONE })],
  ["naming an unknown topic", label({ recallTopicId: "topic-99999" })],
])(
  "keeps a message out of the previous topic when its label is %s, then names it",
  async (_, bad) => {
    const release = Promise.withResolvers<TopicLabelAnswer>();
    const labelTopic = naming(() => release.promise);
    const f = await fixture({ labelTopic });
    f.setTodos([{ ...openTodo(DONE, "Finished work"), state: "done" }]);
    const cobalt = `topic-${await f.send("Which port?", starts("Cobalt routing") + "4417.")}`;
    expect(labelTopic).not.toHaveBeenCalled();
    // Neither this reply nor the next one waits for the naming call.
    const own = `topic-${await f.send("How are releases cut?", bad + "From main.")}`;
    await f.send("How often?", label() + "Weekly.");
    expect(await f.messagesIn(cobalt)).toEqual(["Which port?"]);
    expect(await f.messagesIn(own)).toEqual(["How are releases cut?", "How often?"]);
    expect((await f.topics()).current).toMatchObject({ id: own, title: "Untitled topic" });
    expect((await f.headings()).transcript).toEqual(["Cobalt routing", "Untitled topic"]);

    release.resolve({ subjectId: null, title: "Release schedule" });
    await vi.waitFor(async () =>
      expect(await f.headings()).toEqual({
        transcript: ["Cobalt routing", "Release schedule"],
        navigator: ["Cobalt routing", "Release schedule"],
      }),
    );
    expect(await f.messagesIn(own)).toEqual(["How are releases cut?", "How often?"]);
    expect(labelTopic).toHaveBeenCalledTimes(1);
    expect(labelTopic.mock.calls[0]![0]).toMatchObject({
      message: "How are releases cut?",
      reply: "From main.",
      previous: { message: "Which port?", subjectId: cobalt },
      subjects: [{ id: cobalt, kind: "topic", title: "Cobalt routing" }],
    });
  },
);

it("moves an unlabelled message and its follow-up when the naming call recognizes an open subject", async () => {
  let subjectId = "";
  const f = await fixture({ labelTopic: naming(() => ({ subjectId, title: "Ports" })) });
  f.setTodos([openTodo(OPEN, "Ship the toolbar")]);
  const cobalt = `topic-${await f.send("Which port?", starts("Cobalt routing") + "4417.")}`;
  subjectId = cobalt;
  // The search runs while the message still waits in its own topic, and indexes it there.
  const waiting = `topic-${await f.send(
    "Is indigo the port owner?",
    [say("Looking."), call("topics_search", { query: "port" })],
    "Yes, indigo.",
  )}`;
  await vi.waitFor(async () =>
    expect(await f.messagesIn(cobalt)).toEqual(["Which port?", "Is indigo the port owner?"]),
  );
  expect((await f.headings()).transcript).toEqual(["Cobalt routing"]);

  subjectId = OPEN;
  const tracked = await f.send("Move it left", "Moved.");
  await vi.waitFor(async () =>
    expect(await f.messageNamed("Move it left")).toMatchObject({ taskTodoId: OPEN }),
  );
  await f.send(
    "Check the index",
    [
      say(label({ todoId: OPEN })),
      call("topics_search", { query: "indigo" }),
      call("topic_history", { topicId: waiting }),
      call("topics_list", {}),
    ],
    "Checked.",
  );
  for (const passage of JSON.parse(f.result("topics_search")).passages)
    expect(passage.topicIds).toEqual([cobalt]);
  // The ID the model may still hold leads to the topic it became.
  expect(JSON.parse(f.result("topic_history")).topic.id).toBe(cobalt);
  expect(JSON.parse(f.result("topics_list")).topics.map((t: { id: string }) => t.id)).toEqual([
    cobalt,
  ]);
  expect((await f.messageNamed("Move it left")).entryId).toBe(tracked);
});

it("discards an answer naming a closed or unknown subject, and still separates the message", async () => {
  let subjectId = "topic-99999";
  const f = await fixture({ labelTopic: naming(() => ({ subjectId, title: "Release schedule" })) });
  const cobalt = `topic-${await f.send("Which port?", starts("Cobalt routing") + "4417.")}`;
  await f.runtime.setTopicState!({ topicId: cobalt, state: "resolved" });
  for (const [answer, text] of [
    ["topic-99999", "How are releases cut?"],
    [cobalt, "Who cuts them?"],
  ] as const) {
    subjectId = answer;
    const own = `topic-${await f.send(text, "From main.")}`;
    await vi.waitFor(async () =>
      expect((await f.topics()).current).toMatchObject({ id: own, title: "Release schedule" }),
    );
  }
  expect(await f.messagesIn(cobalt)).toEqual(["Which port?"]);
});

it("keeps an unnamed topic usable when naming fails, retries a bounded number of times, and takes a title from a follow-up", async () => {
  const labelTopic = naming(() => Promise.reject(new Error("offline")));
  const f = await fixture({ labelTopic });
  const own = `topic-${await f.send("How are releases cut?", "From main.")}`;
  await vi.waitFor(() => expect(labelTopic).toHaveBeenCalledTimes(1));
  await f.send("How often?", label() + "Weekly.");
  await vi.waitFor(() => expect(labelTopic).toHaveBeenCalledTimes(2));
  await f.restart();
  await vi.waitFor(() => expect(labelTopic).toHaveBeenCalledTimes(3));
  await f.send("On Mondays?", label() + "Yes.");
  await f.restart();
  expect((await f.topics()).current).toMatchObject({ id: own, title: "Untitled topic" });
  await f.send("Who cuts them?", label({ topicTitle: "Release schedule" }) + "The lead.");
  expect((await f.headings()).navigator).toEqual(["Release schedule"]);
  expect(await f.messagesIn(own)).toHaveLength(4);
  expect(labelTopic).toHaveBeenCalledTimes(3);
});

it("finishes naming after a restart, and files a message whose reply was stopped before any text", async () => {
  let answer: Promise<TopicLabelAnswer> = new Promise(() => {});
  const labelTopic = naming(() => answer);
  const f = await fixture({ labelTopic });
  const cobalt = `topic-${await f.send("Which port?", starts("Cobalt routing") + "4417.")}`;
  const { message: stopped, stop } = await f.hold("How are releases cut?");
  expect(stopped).toMatchObject({ taskAttributionPending: true });
  await stop();
  await f.send("How often?", label() + "Weekly.");
  const own = `topic-${stopped.entryId}`;
  expect(await f.messagesIn(own)).toEqual(["How are releases cut?", "How often?"]);
  expect(await f.messagesIn(cobalt)).toEqual(["Which port?"]);
  // Closing the chat abandons the call without waiting for it or counting it as a failure.
  answer = Promise.resolve({ title: "Release schedule" });
  await f.restart();
  await vi.waitFor(async () =>
    expect((await f.topics()).current).toMatchObject({ id: own, title: "Release schedule" }),
  );
});

it("accepts a label from a later round without a naming call", async () => {
  const labelTopic = naming(() => ({ title: "Unused" }));
  const f = await fixture({ labelTopic });
  await f.send("Which port?", starts("Cobalt routing") + "4417.");
  await f.send(
    "How are releases cut?",
    [say("Checking."), call("topics_list", {})],
    starts("Release schedule") + "From main.",
  );
  expect((await f.headings()).navigator).toEqual(["Cobalt routing", "Release schedule"]);
  await f.restart();
  expect(labelTopic).not.toHaveBeenCalled();
});

const question =
  "Okay, couple of questions about how we decide what belongs to which topic in the chat";
it("never shows a message as its own heading, even when the reply titles it that way", async () => {
  const labelTopic = naming(({ subjects, previous }) => {
    // Already known to be a new subject, so the call is only asked for a title.
    expect({ subjects, previous }).toEqual({ subjects: [], previous: undefined });
    return { title: "How messages get topics" };
  });
  const f = await fixture({ labelTopic });
  await f.send("Which release?", starts("Release schedule") + "June.");
  const own = `topic-${await f.send(question, starts(question.slice(0, 79)) + "The model does.")}`;
  await vi.waitFor(async () =>
    expect(await f.headings()).toEqual({
      transcript: ["Release schedule", "How messages get topics"],
      navigator: ["Release schedule", "How messages get topics"],
    }),
  );
  expect((await f.topics()).current).toMatchObject({ id: own, title: "How messages get topics" });
  expect(labelTopic).toHaveBeenCalledTimes(1);
});

it("shows a neutral heading while the reply to a first message is still being written", async () => {
  const f = await fixture();
  const { stop } = await f.hold(question);
  expect(await f.headings()).toEqual({ transcript: ["New message"], navigator: ["New message"] });
  await stop();
  await vi.waitFor(async () =>
    expect(await f.headings()).toEqual({
      transcript: ["Untitled topic"],
      navigator: ["Untitled topic"],
    }),
  );
});

it("gives messages with quotes or several reply targets a topic, so a follow-up cannot slip back", async () => {
  const f = await fixture();
  f.setTodos([openTodo(DONE, "One"), openTodo(OPEN, "Two")]);
  const cobalt = `topic-${await f.send("Which port?", starts("Cobalt routing") + "4417.")}`;
  await f.sendWith("Too tall", { quote: "Toolbar" }, starts("Toolbar height") + "Lowered.");
  await f.send("Lower still", label() + "Done.");
  const both = await f.sendWith(
    "Compare these two",
    { selectedTodoId: null },
    // Naming one of the two is not a choice this message leaves open.
    label({ todoId: OPEN, newTopic: true, topicTitle: "Order of the two tasks" }) + "One first.",
  );
  await f.send("Why?", label() + "It is smaller.");
  expect(await f.messagesIn(cobalt)).toEqual(["Which port?"]);
  expect(await f.messagesIn(`topic-${both}`)).toEqual(["Compare these two", "Why?"]);
  expect((await f.headings()).transcript).toEqual([
    "Cobalt routing",
    "Toolbar height",
    "Order of the two tasks",
  ]);
});

it("files a message in a to-do or a topic, never both, and carries a to-do's subject on as one topic", async () => {
  const labelTopic = naming(() => ({ title: "Unused" }));
  const f = await fixture({ labelTopic });
  f.setTodos([openTodo(OPEN, "Ship the toolbar")]);
  const cobalt = `topic-${await f.send("Which port?", starts("Cobalt routing") + "4417.")}`;
  const tracked = label({ todoId: OPEN, newTopic: true, topicTitle: "Toolbar work" });
  await f.send("Start on it", tracked + "Started.");
  expect(await f.messageNamed("Start on it")).toMatchObject({ taskTodoId: OPEN });
  expect((await f.messageNamed("Start on it")).topic).toBeUndefined();
  expect(await f.topics()).toMatchObject({ current: null, topics: [{ id: cobalt }] });

  // The to-do is finished and gone from the list, so later talk about it has no to-do.
  f.setTodos([]);
  const after = `topic-${await f.send("Was it hard?", label() + "Not very.")}`;
  await f.send("Which port again?", label({ recallTopicId: cobalt }) + "4417.");
  f.setTodos([openTodo(OPEN, "Ship the toolbar")]);
  await f.send("Reopened it", label({ todoId: OPEN }) + "Fine.");
  await f.send("Anything left?", label() + "No.");
  expect(await f.messagesIn(after)).toEqual(["Was it hard?", "Anything left?"]);
  expect(await f.messagesIn(cobalt)).toEqual(["Which port?", "Which port again?"]);
  expect((await f.topics()).current).toMatchObject({ id: after, title: "Ship the toolbar" });
  expect(labelTopic).not.toHaveBeenCalled();
});

it("names an untitled discussion when the user makes it a to-do", async () => {
  const labelTopic = naming(() => ({ title: "Release schedule" }));
  const f = await fixture({ labelTopic });
  labelTopic.mockRejectedValueOnce(new Error("offline"));
  const first = await f.send("How are releases cut?", "From main.");
  await vi.waitFor(() => expect(labelTopic).toHaveBeenCalledTimes(1));
  await f.runtime.convertTopic!({ inputIds: [first] });
  expect(f.todos()).toEqual([expect.objectContaining({ title: "Release schedule" })]);
  expect(await f.messageNamed("How are releases cut?")).toMatchObject({
    taskTodoId: f.todos()[0]!.id,
    topicTitle: "Release schedule",
  });
  expect(await f.topics()).toMatchObject({ current: null, topics: [] });
});

it("names the new topic when a follow-up lands after its untitled topic was closed", async () => {
  const labelTopic = naming(() => Promise.reject(new Error("offline")));
  const f = await fixture({ labelTopic });
  const first = await f.send("How are releases cut?", "From main.");
  await vi.waitFor(() => expect(labelTopic).toHaveBeenCalledTimes(1));
  await f.runtime.setTopicState!({ topicId: `topic-${first}`, state: "resolved" });
  labelTopic.mockResolvedValue({ title: "Release schedule" });
  const next = await f.send("How often?", label() + "Weekly.");
  // Both still need a title. The closed one is named in place and stays closed.
  await vi.waitFor(async () =>
    expect(await f.topics("active")).toMatchObject({
      current: { id: `topic-${next}`, title: "Release schedule" },
      topics: [],
    }),
  );
  expect(await f.messagesIn(`topic-${first}`)).toEqual(["How are releases cut?"]);
  expect((await f.topics("resolved")).topics.map(({ id }) => id)).toEqual([`topic-${first}`]);
  // A failed call is logged, not shown as a problem with the chat.
  expect((await f.runtime.snapshot()).diagnostics).toEqual([]);
});

it("continues from a message its tools tracked before the reply said anything", async () => {
  const f = await fixture({ labelTopic: naming(() => ({ title: "Unused" })) });
  const cobalt = `topic-${await f.send("Which port?", starts("Cobalt routing") + "4417.")}`;
  await f.send(
    "Build a release checklist",
    [
      say(starts("Release checklist")),
      call("cake", {
        command: "todos.promote-topic",
        input: { turnId: "TURN", target: { title: "Release checklist" } },
      }),
    ],
    "Tracked.",
  );
  await f.send("Start with tagging", label({ todoId: f.todos()[0]!.id }) + "Added.");
  await f.send("Anything else to add?", label() + "No.");
  expect(await f.messagesIn(cobalt)).toEqual(["Which port?"]);
  // The topic that became the to-do keeps the whole subject together for recall.
  expect(await f.messagesIn((await f.topics()).current!.id)).toEqual([
    "Build a release checklist",
    "Start with tagging",
    "Anything else to add?",
  ]);
});

it.each(["Global Cake Chat", "Project Chat"] as const)(
  "%s budgets expanded topic ranges during mid-reply compaction and replays the kept refs after restart",
  async (surface) => {
    let limit = 40_000;
    const f = await fixture({
      ...(surface === "Global Cake Chat" ? { sessionId: CAKE_CHAT_SESSION_ID } : null),
      cakeChatPreferences: () => ({ instructions: "", contextLimitTokens: limit }),
    });
    const needle = "Cerulean fjord gimbal 🧭";
    const body = `${needle}\n${"evidence from the original handover ".repeat(150)}`.trimEnd();
    const id = await f.send(body, `${starts("Navigation handover")}Filed.`);
    const topicId = `topic-${id}`;
    const sessionId = f.runtime.sessionId;
    const ref = messageReference(sessionId, id);
    await f.runtime.compact();
    await f.send("A short follow-up", "Recorded.");
    const base = f.requests.at(-1)!;
    expect(JSON.stringify(base.messages)).not.toContain(body);
    expect(JSON.stringify(base.messages)).toContain(needle);
    limit = durableContextBreakdown(base.messages).totalTokens + 2_600;
    const lookupArgs = { topicId, ref, maxChars: 4_000 };
    const rounds = Array.from({ length: 7 }, (_, i) => [
      call("topic_history", lookupArgs, `page-${i + 1}`),
    ]);
    const start = f.requests.length;
    const currentInput = "Read the original a few times, then complete the reply";
    await f.send(currentInput, ...rounds, "Finished without quoting the source.");

    const reply = f.requests.slice(start);
    expect(reply).toHaveLength(rounds.length + 1);
    const compactedAt = reply.findIndex(({ messages }) =>
      JSON.stringify(messages).includes("<compacted-reply>"),
    );
    expect(compactedAt).toBeGreaterThan(0);
    const afterReset = reply[compactedAt]!;
    expect(JSON.stringify(afterReset.messages)).toContain("already ran");
    expect(JSON.stringify(afterReset.messages)).not.toContain("recentReferences");
    for (const [i, request] of reply.entries()) {
      expect(durableContextBreakdown(request.messages).totalTokens).toBeLessThan(limit);
      expect(JSON.stringify(request.messages)).toContain(currentInput);
      const calls = request.messages.flatMap((message) =>
        message.role === "assistant"
          ? message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []))
          : [],
      );
      const results = request.messages.flatMap((message) =>
        message.role === "toolResult" ? [message.toolCallId] : [],
      );
      expect(results).toEqual(calls);
      if (i) {
        expect(results.at(-1)).toBe(`page-${i}`);
        expect(JSON.parse(resultText(request.messages, `page-${i}`))).toMatchObject({
          ref,
          text: body.slice(0, 4_000),
          nextOffset: 4_000,
        });
      }
    }
    const context = (await f.runtime.snapshot()).usage?.cakeChatContext;
    expect(context?.lastSummary?.reason).toBe("limit");
    expect(await f.parts()).toContainEqual(
      expect.objectContaining({ text: "Finished without quoting the source.", status: "complete" }),
    );

    const storage = await openNodeSqliteStorage(f.runtime.sessionFile);
    try {
      const { items, next } = await storage.scanEntries(
        { conversationId: ROOT_CONVERSATION_ID, order: "ascending" },
        200,
        undefined,
        BACKGROUND_CONTEXT,
      );
      expect(next).toBeUndefined();
      expect(
        items
          .filter((entry) => JSON.stringify(entry).includes(needle))
          .map((entry) => String(entry.id)),
      ).toEqual([id]);
      const results = items
        .flatMap((entry) => (entry.kind === "pi.tool-result" ? (entry.model ?? []) : []))
        .filter(
          (message) => message.role === "toolResult" && message.toolCallId.startsWith("page-"),
        );
      expect(results).toHaveLength(rounds.length);
      expect(
        results.every(
          (message) =>
            message.role === "toolResult" &&
            JSON.stringify(message.details).includes("projectTopicRecall"),
        ),
      ).toBe(true);
      const resets = items.filter((entry) => entry.kind === "pi.reset");
      expect(resets.some((entry) => JSON.stringify(entry.model).includes("recentReferences"))).toBe(
        true,
      );
      expect(
        resets.some((entry) => JSON.stringify(entry.model).includes("<compacted-reply>")),
      ).toBe(true);
    } finally {
      await storage.close(BACKGROUND_CONTEXT);
    }

    limit = 40_000;
    await f.restart();
    await f.send("Continue from the retained result", "Continued.");
    expect(f.result("page-7")).toBe(resultText(reply.at(-1)!.messages, "page-7"));
    await f.runtime.setTopicState!({ topicId, state: "resolved" });
    expect(await f.topics("resolved")).toMatchObject({ topics: [{ id: topicId }] });
    expect(await f.messagesIn(topicId)).toContain(body.slice(0, 640));
    await f.runtime.setTopicState!({ topicId, state: "active" });
    const opened = await f.topics("active");
    expect([opened.current, ...opened.topics]).toContainEqual(
      expect.objectContaining({ id: topicId }),
    );
  },
);

it.each(["Global Cake Chat", "Project Chat"] as const)(
  "%s compacts partway through a reply with many tool calls and finishes that reply",
  async (surface) => {
    const limit = 32_000;
    const f = await fixture(
      {
        ...(surface === "Global Cake Chat" ? { sessionId: CAKE_CHAT_SESSION_ID } : null),
        cakeChatPreferences: () => ({ instructions: "", contextLimitTokens: limit }),
      },
      { measured: true },
    );
    await f.send("Hello", "Hi.");
    const base = requestTokens(f.requests.at(-1)!);
    // Leave room for only a few of the coming tool rounds.
    const history =
      `NEEDLE_IN_HISTORY ${"old detail ".repeat(Math.floor(((limit - base - 4_000) * 3.5) / 11))}`.trim();
    await f.send(history, "Noted.");
    const before = f.requests.length;
    const message = "Look through the archive, then answer";
    const rounds = Array.from({ length: 8 }, (_, index) => [
      call("archive_search", { query: "old detail", limit: 20 }, `search-${index + 1}`),
      call("archive_read", { entryId: 1, section: "record" }, `read-${index + 1}`),
    ]);
    await f.send(
      message,
      ...rounds,
      [call("archive_search", { query: "NEEDLE_IN_HISTORY" }, "needle")],
      "The final answer.",
    );

    const reply = f.requests.slice(before);
    expect(reply).toHaveLength(rounds.length + 2);
    const compactedAt = reply.findIndex(
      (request) => !JSON.stringify(request.messages).includes(history),
    );
    expect(compactedAt).toBeGreaterThan(1);
    for (const request of reply) {
      expect(requestTokens(request)).toBeLessThan(limit);
      expect(JSON.stringify(request.messages)).toContain(message);
      const calls = request.messages.flatMap((item) =>
        item.role === "assistant"
          ? item.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []))
          : [],
      );
      const results = request.messages.flatMap((item) =>
        item.role === "toolResult" ? [item.toolCallId] : [],
      );
      expect(results).toEqual(calls);
    }
    // The compacted original is still found through the archive.
    expect(f.result("needle")).toContain("NEEDLE_IN_HISTORY");
    const transcript = JSON.stringify(await f.parts());
    expect(transcript).toContain("The final answer.");
    expect(transcript).not.toContain("Model request failed");
    const context = (await f.runtime.snapshot()).usage?.cakeChatContext;
    expect(context?.lastSummary?.reason).toBe("limit");
    expect(context?.totalTokens).toBeLessThan(limit);
  },
);
