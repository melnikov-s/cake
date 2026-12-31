import { describe, expect, it } from "vitest";
import type { ProjectTodo } from "../../../src/contracts/projects/project-todos";
import {
  DISCUSSION_AGE_MS,
  suggestions,
  emptyTodoRecommendations,
  forgetClosed,
  keepTodo,
  putFirst,
  recommendedNext,
  recommendTodos,
  skipTodo,
  type LinkedWork,
  type TodoRecommendations,
} from "../../../src/contracts/projects/todo-recommendations";
import type { SessionLanding } from "../../../src/contracts/worktrees/session-landing";

const idle: LinkedWork = { working: new Set(), landings: new Map() };
const landing = (...landings: SessionLanding[]): LinkedWork => ({
  ...idle,
  landings: new Map(landings.map((item) => [item.sessionId, item])),
});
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
const order = (items: readonly ProjectTodo[], saved = emptyTodoRecommendations(), work = idle) =>
  recommendTodos(items, saved, work).map(({ id }) => id);

describe("interrupted discussions", () => {
  const reason = "Pause agreed.";
  const nextStep = "Build it?";
  const topic = { subjectId: "topic-design", title: "Design", reason, nextStep, at: 100 };
  const design = { ...topic, subjectId: "design", revision: 0 };
  const items = [todo("backlog"), todo("design", { associations: [linked("session")] })];
  const saved = { ...ranking("backlog"), discussions: [topic, design] };
  const ids = (order: TodoRecommendations, work = idle, now = 101) =>
    suggestions(items, order, work, now).map((entry) => entry.id);
  it("keeps Needs you, explicit priorities, Skip and pending openings ahead of contextual judgment", () => {
    expect(ids(saved)).toEqual(["topic-design", "design", "backlog"]);
    expect(
      ids({ ...saved, ranked: saved.ranked.map((item) => ({ ...item, priority: true })) }),
    ).toEqual(["backlog", "topic-design", "design"]);
    expect(
      recommendedNext(
        [...items, todo("urgent", { needsAttention: true, attentionReason: "Choose" })],
        saved,
        idle,
        new Set(),
        101,
      ),
    ).toBeUndefined();
    expect(recommendedNext(items, saved, idle, new Set(["topic-design"]), 101)?.id).toBe("design");
    const skipped = skipTodo(skipTodo(saved, "design"), "topic-design");
    expect(ids(forgetClosed(skipped, { items }))).toEqual(["backlog", "design", "topic-design"]);
  });
  it("expires from the exchange, ignores active work and forgets superseded to-do revisions", () => {
    expect(ids(saved, idle, 100 + DISCUSSION_AGE_MS)).toEqual(["backlog", "design"]);
    expect(ids(saved, { ...idle, working: new Set(["session"]) })).toEqual([
      "topic-design",
      "backlog",
    ]);
    for (const change of [
      { revision: 1 },
      { state: "done" as const },
      { snoozedUntil: "2030-01-01T00:00:00.000Z" },
    ]) {
      const updated = forgetClosed(saved, { items: [items[0]!, todo("design", change)] });
      expect(updated.discussions).toEqual([topic]);
    }
  });
});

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
    const work = { ...idle, working: new Set(["busy", "worker"]) };
    expect(order(items, emptyTodoRecommendations(), work)).toEqual([]);
    expect(order(items)).toEqual(["session at work", "subagent at work"]);
  });
});

describe("while finished work of a to-do lands", () => {
  const items = [
    todo("old", { createdAt: "2026-11-02T12:00:00.000Z" }),
    todo("landing", {
      createdAt: "2026-12-02T12:00:00.000Z",
      associations: [linked("ended"), linked("s")],
      completionReviews: { ended: review, s: review },
    }),
  ];
  const underway = landing({ sessionId: "s", state: "underway" });

  it("leaves the to-do out, unless the chat's agent ranked it as it is now", () => {
    expect(order(items, emptyTodoRecommendations(), underway)).toEqual(["old"]);
    expect(recommendTodos(items, ranking("landing"), underway)[0]).toMatchObject({
      id: "landing",
      from: "you",
      reason: "Why landing.",
    });
    const changed = items.map((item) => ({ ...item, revision: 1 }));
    expect(order(changed, ranking("landing"), underway)).toEqual(["old"]);
    // Two skips would ask whether to close it.
    const skipped = skipTodo(skipTodo(emptyTodoRecommendations(), "landing"), "landing");
    expect(order(items, skipped, underway)).toEqual(["old"]);
  });

  it.each([
    ["waits-for-start", undefined, "no batch starts by itself"],
    ["stopped", undefined, "its merge batch was stopped"],
    ["stopped", "main fails its check", "the merge queue stopped: main fails its check."],
    ["unmerged", undefined, "Cake does not merge it by itself"],
    ["failed", undefined, "could not be merged"],
    ["unresolved", undefined, "its session is still open"],
  ] as const)("puts it first with the reason when it is %s (%s)", (state, problem, reason) => {
    const work = landing({ sessionId: "s", state, ...(problem ? { problem } : null) });
    const [first] = recommendTodos(items, emptyTodoRecommendations(), work);
    expect(first).toMatchObject({ id: "landing", from: "rule" });
    expect(first?.reason).toContain(reason);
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

  const next = (saved: TodoRecommendations, all = items) =>
    recommendedNext(all, saved, idle, new Set());

  it("puts a to-do last on the first and the second skip, and asks when its turn comes again", () => {
    let saved = ranking("c");
    const seen: string[] = [];
    const skip = () => {
      const { id, asksToClose } = next(saved)!;
      expect(asksToClose).toBe(false);
      seen.push(id);
      saved = skipTodo(saved, id);
      expect(order(items, saved).at(-1)).toBe(id);
    };
    for (let turn = 0; turn < 8; turn++) skip();
    expect(seen).toEqual(["c", "a", "b", "d", "c", "a", "b", "d"]);
    expect(next(saved)).toMatchObject({ id: "c", skips: 2, asksToClose: true });
    // One the user has not seen yet goes before it.
    expect(next(saved, [...items, todo("new")])).toMatchObject({ id: "new", asksToClose: false });
    saved = keepTodo(saved, "c");
    expect(order(items, saved)).toEqual(["a", "b", "d", "c"]);
    expect(recommendTodos(items, saved, idle).at(-1)).toMatchObject({ id: "c", skips: 0 });
  });

  it("can skip only while another to-do would take the place", () => {
    const two = items.slice(0, 2);
    expect(next(ranking(), two)).toMatchObject({ id: "a", canSkip: true });
    expect(recommendedNext(two, ranking(), idle, new Set(["b"]))).toMatchObject({
      id: "a",
      canSkip: false,
    });
  });

  const chosen = (...ids: string[]) =>
    ids.map((id) => ({ id, reason: "Urgent.", nextStep: "Fix it.", revision: 0 }));

  it("puts what the chat's agent chose first, or in place of the rest, also if it was kept", () => {
    const saved = keepTodo(skipTodo(ranking("a", "b"), "d"), "d");
    expect(order(items, saved)).toEqual(["a", "b", "c", "d"]);
    expect(order(items, putFirst(saved, chosen("d")))).toEqual(["d", "a", "b", "c"]);
    expect(putFirst(saved, chosen("d"), { replace: true }).ranked).toEqual(chosen("d"));
  });

  it.each([{ replace: false }, { replace: true }])(
    "keeps skipped to-dos last in the order of their skips when the agent ranks them (%o)",
    (options) => {
      const saved = skipTodo(skipTodo(skipTodo(ranking("b"), "b"), "a"), "b");
      const ranked = putFirst(saved, chosen("b", "a", "d"), options);
      expect(order(items, ranked)).toEqual(["d", "c", "a", "b"]);
      expect(ranked.skips).toEqual({ a: 1, b: 2 });
      expect(recommendTodos(items, ranked, idle).at(-1)).toMatchObject({ reason: "Urgent." });
    },
  );

  it("brings back only the skipped to-do the user asked for, and doesn't ask to close it", () => {
    const saved = skipTodo(skipTodo(skipTodo(ranking(), "a"), "b"), "b");
    const back = putFirst(saved, chosen("a", "b"), { bringBack: ["b"] });
    expect(order(items, back)).toEqual(["b", "c", "d", "a"]);
    expect(next(back)).toMatchObject({ id: "b", asksToClose: false });
    expect(back.skips).toEqual({ a: 1 });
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
