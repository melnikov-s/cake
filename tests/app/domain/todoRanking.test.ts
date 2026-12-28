import { describe, expect, it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import type {
  RunTemporaryAgent,
  TemporaryAgentTask,
} from "../../../src/contracts/pi/temporary-agent";
import type { JsonObject } from "../../../src/contracts/serialization/json-contract";
import { shortId } from "../../../src/contracts/project-sessions/session-reference";
import { setMemoryRecallModel, setUtilityModel } from "../../../src/domain/application/application";
import {
  answer,
  recommend,
  recommended,
} from "../../../src/domain/projects/projectTodoRecommendation";
import * as todos from "../../../src/domain/projects/projectTodos";
import { initialize, rankingDue } from "../../../src/domain/projects/todoRanking";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ChatMemoryStorage } from "../../../src/services/storage/ChatMemoryStorage";
import {
  ask,
  chat,
  otherProject,
  project,
  withPermanentChats,
} from "../helpers/permanentChatFixture";
import { workLayer } from "../helpers/workLayer";

const usage = { tokens: 10, costUsd: 0.001 };
type Call = (tool: string, input: JsonObject) => Promise<{ text: string; done?: boolean }>;

/** An agent that does `work` on each run, and the tasks it was given. */
function ranker(work: (call: Call, task: TemporaryAgentTask) => Promise<unknown>) {
  const tasks: TemporaryAgentTask[] = [];
  const run: RunTemporaryAgent = async (task) => {
    tasks.push(task);
    await work(async (name, input) => {
      const tool = task.tools.find((tool) => tool.name === name);
      if (!tool) throw new Error(`No tool ${name}`);
      return tool.execute(input, task.signal);
    }, task);
    return usage;
  };
  return { tasks, run };
}
const entry = (id: string, reason = `Why ${shortId(id)}.`) => ({
  id: shortId(id),
  reason,
  nextStep: "Check it.",
});
const pause = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 20)));
/** The agent's tools read from a real database, so a run takes real time. It ends with a record
 * that makes the next one not due. */
const runsEnd = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  for (let attempt = 0; attempt < 200; attempt++) {
    yield* pause;
    const state = (yield* ApplicationState).snapshot();
    const model = state.memoryRecallModel ?? state.utilityModel;
    if (!model || !state.projects.some((item) => rankingDue(item, new Set(), now))) return;
  }
});
/** Lets time pass in steps, so that a run that is due starts and ends. */
const pass = Effect.fnUntraced(function* (minutes: number) {
  for (let step = 0; step < 3; step++) {
    yield* TestClock.adjust(`${minutes * 20} seconds`);
    yield* TestClock.adjust("5 seconds");
    yield* runsEnd;
  }
});
const create = Effect.fnUntraced(function* (scope: string, ...titles: string[]) {
  const ids: string[] = [];
  for (const title of titles)
    ids.push((yield* todos.create(scope, { title, description: `About ${title}` })).id);
  return ids;
});
const shownIds = Effect.map(recommended(project), (all) => all.map(({ id }) => id));
const close = Effect.fnUntraced(function* (id: string) {
  const { items } = yield* todos.list(project);
  const { revision } = items.find((item) => item.id === id)!;
  yield* todos.update(project, { id, expectedRevision: revision, state: "done" });
});

const withRanker = <A, E, R>(use: Effect.Effect<A, E, R>) =>
  withPermanentChats(
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-23T12:00:00Z"));
      yield* setUtilityModel({ provider: "p", modelId: "small", thinkingLevel: "off" });
      return yield* use;
    }).pipe(Effect.provide(workLayer()), Effect.scoped),
  );

describe("ranking the open to-dos", () => {
  it.effect("reads only this project's to-dos and chat, and leaves no message in it", () =>
    withRanker(
      Effect.gen(function* () {
        const [first, second, third] = yield* create(project, "Icons", "Search", "Build");
        yield* create(otherProject, "Bread");
        yield* ask(chat, "t1", Date.now(), {
          text: "Search is urgent",
          subject: { _tag: "Todo", id: second!, chatId: chat.chatId },
        });
        const memory = yield* ChatMemoryStorage;
        const latest = memory.latestMessages({
          scope: { chatId: chat.chatId },
          exceptTurnIds: [],
          limit: 10,
        });
        const before = yield* latest;
        let details = "";
        const agent = ranker(async (call, { prompt }) => {
          if (prompt.includes("Bread")) return;
          details = (await call("todo_read", { id: shortId(second!) })).text;
          const accepted = await call("rank", {
            todos: [entry(second!, "You called it urgent."), entry(third!)],
          });
          expect(accepted.done).toBe(true);
        });
        yield* initialize(agent.run);
        expect(yield* shownIds).toEqual([first, second, third]);
        yield* pass(1);
        expect(yield* shownIds).toEqual([second, third, first]);
        expect((yield* recommended(project))[0]).toMatchObject({
          reason: "You called it urgent.",
          nextStep: "Check it.",
        });
        expect(agent.tasks).toHaveLength(2);
        const task = agent.tasks.find(({ prompt }) => !prompt.includes("Bread"));
        expect(task?.tools.map(({ name }) => name)).toEqual(["todo_read", "rank"]);
        expect(task?.selection).toMatchObject({ provider: "p", modelId: "small" });
        expect(task?.prompt).toContain("Search is urgent");
        expect(task?.prompt).not.toContain("Bread");
        expect(details).toContain("About Search");
        expect(details).toContain("Search is urgent");
        expect(yield* latest).toEqual(before);
      }),
    ),
  );

  it.effect("uses the memory recall model if one is chosen, and does not run without a model", () =>
    withRanker(
      Effect.gen(function* () {
        const [first] = yield* create(project, "Icons");
        const agent = ranker((call) => call("rank", { todos: [entry(first!)] }));
        yield* setUtilityModel(undefined);
        yield* initialize(agent.run);
        yield* pass(10);
        expect(agent.tasks).toHaveLength(0);
        yield* setMemoryRecallModel({ provider: "p", modelId: "recall", thinkingLevel: "off" });
        yield* pass(1);
        expect(agent.tasks.map(({ selection }) => selection.modelId)).toEqual(["recall"]);
      }),
    ),
  );

  it.effect.each([
    ["fails", () => Promise.reject(new Error("Provider down"))],
    ["says nothing", () => Promise.resolve()],
    ["hands in nonsense", (call: Call) => call("rank", { todos: "all of them" })],
  ] as const)("keeps the rule in charge and does not run again when it %s", ([, work]) =>
    withRanker(
      Effect.gen(function* () {
        const ids = yield* create(project, "Icons", "Search", "Build", "Tests");
        const agent = ranker(work);
        yield* initialize(agent.run);
        yield* pass(120);
        expect(agent.tasks).toHaveLength(1);
        expect(yield* shownIds).toEqual(ids);
        expect((yield* recommended(project))[0]?.reason).toBe("Open since Dec 23, 2026.");
      }),
    ),
  );

  it.effect("drops closed, foreign and unknown to-dos from its answer", () =>
    withRanker(
      Effect.gen(function* () {
        const [first, second, third] = yield* create(project, "Icons", "Search", "Build");
        const [foreign] = yield* create(otherProject, "Bread");
        const context = yield* Effect.context<ApplicationState>();
        const agent = ranker(async (call, { prompt }) => {
          if (prompt.includes("Bread")) return;
          const list = { todos: [entry(foreign!), entry("nobody"), entry(third!), entry(second!)] };
          const refused = await call("rank", list);
          expect(refused).toMatchObject({ text: expect.stringContaining(shortId(foreign!)) });
          expect(refused.done).toBeUndefined();
          // Closed while the agent was at work.
          await Effect.runPromiseWith(context)(close(third!));
          expect((await call("rank", list)).done).toBe(true);
        });
        yield* initialize(agent.run);
        yield* pass(1);
        expect(yield* shownIds).toEqual([second, first]);
        const saved = (yield* ApplicationState)
          .snapshot()
          .projects.find(({ path }) => path === project)?.todoRecommendations;
        expect(saved?.ranked.map(({ id }) => id)).toEqual([second]);
      }),
    ),
  );

  it.effect("runs again when few ranked ones are left, or later when to-dos changed", () =>
    withRanker(
      Effect.gen(function* () {
        const ids = yield* create(project, "A", "B", "C", "D", "E", "F");
        const agent = ranker((call, { prompt }) =>
          call("rank", {
            todos: ids
              .filter((id) => prompt.includes(shortId(id)))
              .slice(0, 3)
              .map((id) => entry(id)),
          }),
        );
        yield* initialize(agent.run);
        yield* TestClock.adjust("20 seconds");
        yield* pause;
        // The to-dos were added a moment ago.
        expect(agent.tasks).toHaveLength(0);
        yield* pass(1);
        expect(agent.tasks).toHaveLength(1);
        yield* pass(120);
        expect(agent.tasks).toHaveLength(1);

        yield* answer(project, ids[0]!, "skip", 0);
        yield* pass(5);
        expect(agent.tasks).toHaveLength(2);
        yield* pass(120);
        expect(agent.tasks).toHaveLength(2);

        yield* create(project, "New");
        yield* pass(2);
        expect(agent.tasks).toHaveLength(3);
        // Constant changes don't make it run constantly.
        for (let change = 0; change < 4; change++) {
          yield* create(project, `More ${change}`);
          yield* pass(5);
        }
        expect(agent.tasks).toHaveLength(3);
        yield* pass(15);
        expect(agent.tasks).toHaveLength(4);
      }),
    ),
  );

  it.effect("does not run because Needs attention hides the recommendation", () =>
    withRanker(
      Effect.gen(function* () {
        const ids = yield* create(project, "A", "B", "C");
        const agent = ranker((call) => call("rank", { todos: ids.map((id) => entry(id)) }));
        yield* initialize(agent.run);
        yield* pass(1);
        expect(agent.tasks).toHaveLength(1);
        const saved = Effect.map(
          ApplicationState,
          (state) =>
            state.snapshot().projects.find(({ path }) => path === project)?.todoRecommendations,
        );
        const before = yield* saved;
        yield* todos.update(project, {
          id: ids[0]!,
          expectedRevision: 0,
          needsAttention: true,
          attentionReason: "Choose a color",
        });
        // One ranked to-do fewer to show, and a change after the rest between two runs.
        yield* pass(120);
        expect(agent.tasks).toHaveLength(1);
        expect(yield* saved).toEqual(before);
      }),
    ),
  );

  it.effect("keeps what the chat's agent chose before its own order", () =>
    withRanker(
      Effect.gen(function* () {
        const [first, second, third] = yield* create(project, "A", "B", "C");
        const chosen = { id: third!, reason: "The user asked for it.", nextStep: "Test it." };
        expect(yield* recommend(project, { items: [chosen] })).toEqual(chosen);
        const agent = ranker((call) =>
          call("rank", { todos: [entry(second!), entry(third!), entry(first!)] }),
        );
        yield* initialize(agent.run);
        yield* pass(1);
        expect(yield* shownIds).toEqual([third, second, first]);
        expect((yield* recommended(project))[0]).toMatchObject(chosen);
      }),
    ),
  );

  it.effect("never has two runs at once, and ends one that takes too long", () =>
    withRanker(
      Effect.gen(function* () {
        const ids = yield* create(project, "A", "B");
        yield* create(otherProject, "Bread");
        let running = 0;
        let most = 0;
        const agent = ranker(async (_call, { signal }) => {
          most = Math.max(most, ++running);
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => {
              running--;
              resolve();
            }),
          );
        });
        yield* initialize(agent.run);
        for (let minute = 0; minute < 20 && agent.tasks.length < 2; minute++) {
          yield* TestClock.adjust("1 minute");
          yield* pause;
        }
        yield* TestClock.adjust("3 minutes");
        yield* pause;
        expect(agent.tasks).toHaveLength(2);
        expect({ most, running }).toEqual({ most: 1, running: 0 });
        expect(yield* shownIds).toEqual(ids);
      }),
    ),
  );
});
