import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { Harness, LiveDoc, MemoryStorage, createRegistry } from "@earendil-works/pi-durable";
import { createAssistantMessageEventStream, type Message } from "@earendil-works/pi-durable-ai";
import { expect, it, vi } from "vitest";
import type { ProjectTodo } from "../../../../src/contracts/projects/project-todos";
import { todoMessageMatches } from "../../../../src/renderer/lib/todo-message-matches";
import {
  readDurableOriginalPage,
  readTaskRanges,
} from "../../../../src/services/pi-durable/durable-chat-history";
import { TaskAttributionDoc } from "../../../../src/services/pi-durable/durable-task-attribution";
import {
  durableInputText,
  withoutDurableInputPresentation,
} from "../../../../src/services/pi-durable/durable-input-presentation";
import {
  hasSharedTodoQuotes,
  withSharedTodoEvidence,
  type SharedTodoRecall,
} from "../../../../src/services/pi-durable/durable-shared-todo-recall";
import { durableAnswer, durableModels } from "../../../fixtures/durable-chat";

const todo: ProjectTodo = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Review release readiness",
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
};

it.each(["proven", "unknown", "ambiguous", "old task"] as const)(
  "requires exact current continuation ownership for streaming Focus and recall (%s)",
  async (proof) => {
    const storage = new MemoryStorage();
    const { models } = durableModels();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const partial = {
      ...durableAnswer("Still checking release readiness"),
      stopReason: "pending" as const,
    };
    const stopped = {
      ...durableAnswer(""),
      stopReason: "error" as const,
      errorMessage: "Fixture interrupted previous attempt",
    };
    let calls = 0;
    vi.mocked(models.streamSimple).mockImplementation(() => {
      const stream = createAssistantMessageEventStream();
      if (++calls === 1)
        queueMicrotask(() => stream.push({ type: "error", reason: "error", error: stopped }));
      else {
        stream.push({ type: "start", partial });
        started.resolve();
        void release.promise.then(() =>
          stream.push({
            type: "done",
            reason: "stop",
            message: durableAnswer("Release check complete"),
          }),
        );
      }
      return stream;
    });
    const harness = await Harness.open(
      storage,
      { models, registry: createRegistry(), settings: { compaction: { enabled: false } } },
      context,
    );
    try {
      const root = await harness.root(context, {
        agent: { model: { provider: "fixture", modelId: "fixture" } },
      });
      const text = "Review release readiness";
      const input = durableInputText(
        text,
        [],
        false,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        root.id,
        { todoId: todo.id, first: true },
      );
      const original = await (
        await root.submit({ type: "input", content: input }, context)
      ).wait(context);
      if (
        original.type !== "input" ||
        original.status !== "unanswered" ||
        original.entry === undefined
      )
        throw new Error("Expected a placed original from an interrupted generation");
      const entry = String(original.entry);
      const oldTask = await root.commit(async (tx) => {
        (await tx.doc(TaskAttributionDoc, root.id)).inputs[entry] = {
          pending: false,
          todoId: todo.id,
        };
        return (await tx.doc(LiveDoc, root.id)).runFailure?.taskId;
      }, context);
      const continued = await root.submit({ type: "continue" }, context);
      await started.promise;
      const reply = await root.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, root.id);
        const run = live.run;
        if (!run || run.inputs[0] !== continued.id)
          throw new Error("Expected an active continuation receipt");
        const doc = await tx.doc(TaskAttributionDoc, root.id);
        doc.generations =
          proof === "proven"
            ? { [String(run.taskId)]: [entry] }
            : proof === "old task"
              ? { [String(oldTask)]: [entry] }
              : proof === "ambiguous"
                ? { [String(run.taskId)]: [entry, "9999"] }
                : {};
        const { attribution, ranges } = await readTaskRanges(tx, root.id, true);
        return (
          await readDurableOriginalPage(
            {
              entries: (query, limit, cursor) =>
                tx.scanEntries({ ...query, conversationId: root.id }, limit, cursor),
            },
            undefined,
            undefined,
            undefined,
            undefined,
            attribution.inputs,
            undefined,
            { id: "continuing", message: partial },
            true,
            undefined,
            ranges,
          )
        ).parts.find(
          (part) => part.kind === "text" && part.text === "Still checking release readiness",
        );
      }, context);
      expect(reply).toBeDefined();
      expect(todoMessageMatches(reply!, "project-chat", todo)).toBe(proof === "proven");
      expect(reply?.taskFocus).toEqual(
        proof === "proven"
          ? { inputIds: [entry], todoId: todo.id, active: true }
          : { inputIds: [] },
      );
      const live = await root.context(context);
      const callId = "fixture-stale-search";
      const messages: Message[] = [
        ...live.messages.map((message) => withoutDurableInputPresentation(message)),
        durableAnswer("", [
          {
            type: "toolCall",
            name: "todo_context_search",
            id: callId,
            arguments: { todoId: todo.id, query: "release" },
          },
        ]),
        {
          role: "toolResult",
          toolCallId: callId,
          toolName: "todo_context_search",
          content: [{ type: "text", text: "marker" }],
          isError: false,
          timestamp: 2,
          details: { sharedTodoSubmission: proof === "proven" ? original.id : continued.id },
        },
      ];
      const recall = vi.fn<SharedTodoRecall>().mockResolvedValue({
        todoId: todo.id,
        title: todo.title,
        evidence: [
          {
            ref: "original",
            source: "Cake Chat",
            role: "user",
            timestamp: 1,
            excerpt: "Use the revised date",
          },
        ],
      });
      const provider = await withSharedTodoEvidence({
        root,
        harness,
        storage,
        messages,
        recall,
        recoveredInput:
          proof === "unknown" ? undefined : { continuation: continued.id, original: original.id },
        signal: new AbortController().signal,
        fits: () => true,
      });
      if (proof === "proven") {
        expect(recall).toHaveBeenCalledExactlyOnceWith(
          todo.id,
          expect.stringContaining(text),
          true,
          expect.any(AbortSignal),
        );
        expect(hasSharedTodoQuotes(provider)).toBe(true);
        expect(provider.at(-1)).toEqual(messages.at(-1));
      } else {
        expect(recall).not.toHaveBeenCalled();
        expect(provider).toBe(messages);
      }
      expect(hasSharedTodoQuotes((await root.context(context)).messages)).toBe(false);
      release.resolve();
      await continued.wait(context);
    } finally {
      release.resolve();
      await harness.close(context);
    }
  },
);
