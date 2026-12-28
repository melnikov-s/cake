import { describe, expect, it } from "vitest";
import type { ProjectTodo } from "../../../src/contracts/projects/project-todos";
import {
  emptyTodoRecommendations,
  forgetClosed,
  keepTodo,
  putFirst,
  recommendTodos,
  skipTodo,
  type TodoRecommendations,
} from "../../../src/contracts/projects/todo-recommendations";

const idle = new Set<string>();
const todo = (id: string, fields: Partial<ProjectTodo> = {}): ProjectTodo => ({
  id,
  title: id,
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
  ...fields,
});
const linked = (sessionId: string) => ({ kind: "session" as const, sessionId, title: "Work" });
const review = "00000000-0000-4000-8000-000000000001";
const ranking = (...ids: string[]): TodoRecommendations => ({
  ...emptyTodoRecommendations(),
  ranked: ids.map((id) => ({ id, reason: `Why ${id}.`, nextStep: `Do ${id}.`, revision: 0 })),
});
const order = (
  items: readonly ProjectTodo[],
  saved = emptyTodoRecommendations(),
  working: ReadonlySet<string> = idle,
) => recommendTodos(items, saved, working).map(({ id }) => id);

describe("without a ranking", () => {
  it("starts with ended work that needs a check, then goes from the oldest to the newest", () => {
    const ended = { associations: [linked("s")], completionReviews: { s: review } };
    const items = [
      todo("new", { createdAt: "2026-12-20T00:00:00.000Z" }),
      todo("old", { createdAt: "2026-11-02T12:00:00.000Z" }),
      todo("undated"),
      todo("more to do", {
        ...ended,
        createdAt: "2026-12-21T00:00:00.000Z",
        remainingWork: "Add the phone layout.",
      }),
      todo("half ended", {
        ...ended,
        associations: [linked("s"), linked("other")],
        createdAt: "2026-12-22T00:00:00.000Z",
      }),
      todo("ended", { ...ended, createdAt: "2026-12-23T00:00:00.000Z" }),
    ];
    expect(order(items)).toEqual(["ended", "undated", "old", "new", "more to do", "half ended"]);
    const said = Object.fromEntries(
      recommendTodos(items, emptyTodoRecommendations(), idle).map(({ id, reason, nextStep }) => [
        id,
        { reason, nextStep },
      ]),
    );
    expect(said.ended?.reason).toBe("Its linked work has ended.");
    expect(said.old?.reason).toBe("Open since Nov 2, 2026.");
    expect(said.undated?.reason).toBe("One of the oldest open to-dos.");
    expect(said["more to do"]?.nextStep).toBe("Still to do: Add the phone layout.");
  });

  it("leaves out what the user can't act on", () => {
    const items = [
      todo("done", { state: "done" }),
      todo("snoozed", { snoozedUntil: "2030-01-01T00:00:00.000Z" }),
      todo("attention", { needsAttention: true, attentionReason: "Choose" }),
      todo("session at work", { associations: [linked("busy"), linked("quiet")] }),
      todo("subagent at work", {
        associations: [
          { kind: "subagent", parentSessionId: "quiet", handleId: "worker", title: "Work" },
        ],
      }),
    ];
    const working = new Set(["busy", "worker"]);
    expect(order(items, emptyTodoRecommendations(), working)).toEqual([]);
    expect(order(items)).toEqual(["session at work", "subagent at work"]);
  });
});

describe("with a ranking", () => {
  const items = ["a", "b", "c", "d"].map((id) => todo(id));

  it("shows ranked to-dos first and ignores entries that no longer apply", () => {
    const saved = ranking("gone", "c", "b");
    expect(order(items, saved)).toEqual(["c", "b", "a", "d"]);
    expect(recommendTodos(items, saved, idle)[0]).toMatchObject({
      reason: "Why c.",
      nextStep: "Do c.",
    });
    expect(
      order(
        items.map((item) => (item.id === "c" ? { ...item, state: "done" as const } : item)),
        saved,
      ),
    ).toEqual(["b", "a", "d"]);
  });

  it("goes through every to-do before a skipped one comes back, then asks about it", () => {
    let saved = ranking("c");
    const seen: string[] = [];
    const skip = () => {
      const [next] = recommendTodos(items, saved, idle);
      seen.push(next!.id);
      saved = skipTodo(saved, next!.id);
    };
    for (let turn = 0; turn < 5; turn++) skip();
    expect(seen).toEqual(["c", "a", "b", "d", "c"]);
    // Two skips: it stays until the user answers.
    expect(recommendTodos(items, saved, idle)[0]).toMatchObject({ id: "c", skips: 2 });
    saved = keepTodo(saved, "c");
    expect(order(items, saved)).toEqual(["a", "b", "d", "c"]);
    expect(recommendTodos(items, saved, idle).at(-1)).toMatchObject({ id: "c", skips: 0 });
  });

  it("puts what the chat's agent chose first, or in place of the rest", () => {
    const saved = skipTodo(ranking("a", "b"), "d");
    const chosen = [{ id: "d", reason: "Urgent.", nextStep: "Fix it.", revision: 0 }];
    expect(order(items, putFirst(saved, chosen))).toEqual(["d", "a", "b", "c"]);
    expect(putFirst(saved, chosen, true).ranked).toEqual(chosen);
  });

  it.each([
    ["changed since", 1, 0],
    ["ranked by a version that saved no revision", 0, undefined],
  ])("keeps the place but not the reason of a to-do %s", (_case, revision, judged) => {
    const [first, ...rest] = ranking("c", "b").ranked;
    const { revision: _revision, ...entry } = first!;
    const saved = {
      ...emptyTodoRecommendations(),
      ranked: [{ ...entry, ...(judged === undefined ? null : { revision: judged }) }, ...rest],
    };
    const changed = items.map((item) => (item.id === "c" ? { ...item, revision } : item));
    const [next, second, third] = recommendTodos(changed, saved, idle);
    expect(next).toMatchObject({
      id: "c",
      from: "outdated",
      reason: "One of the oldest open to-dos.",
      nextStep: "Start it, or close it if it is no longer needed.",
    });
    expect(second).toMatchObject({ id: "b", from: "you", reason: "Why b." });
    expect(third).toMatchObject({ id: "a", from: "rule" });
  });

  it("forgets closed to-dos, and only the reason of snoozed ones", () => {
    const saved = skipTodo(skipTodo(ranking("a", "b", "c"), "a"), "b");
    expect(forgetClosed(saved, { items })).toBe(saved);
    const changed = [
      todo("a", { state: "done" }),
      todo("b", { snoozedUntil: "2030-01-01T00:00:00.000Z" }),
      todo("c"),
    ];
    const kept = forgetClosed(saved, { items: changed });
    expect(kept.ranked.map(({ id }) => id)).toEqual(["c"]);
    expect(kept.later).toEqual(["b"]);
    expect(kept.skips).toEqual({ b: 1 });
  });
});
