import { it } from "@effect/vitest";
import { seedHistoricalTodo } from "../helpers/projectTodoHarness";
import { Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect";
import { expect } from "vitest";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import { PiModels } from "../../../src/services/pi/PiModels";
import { ProjectTodoReports } from "../../../src/services/projects/ProjectTodoReports";
import {
  defaultApplicationState,
  ApplicationState as State,
} from "../../../src/contracts/application/application-data";
import {
  CAKE_CHAT_TODO_SCOPE,
  PROJECT_TODO_SUMMARY_GUIDANCE,
} from "../../../src/contracts/projects/project-todos";
import {
  PiModelCompletionError,
  type BoundedCompletionInput,
} from "../../../src/contracts/pi/model-data";
import { upsertProject } from "../../../src/domain/application/application";
import * as todos from "../../../src/domain/projects/projectTodos";
import * as updates from "../../../src/domain/projects/projectTodoUpdates";
import { fakePiModels } from "../../helpers/fakes/piModels";

const model = { provider: "test", modelId: "utility", thinkingLevel: "minimal" as const };
const report = {
  sessionId: "session-one",
  projectPath: "/project",
  entryId: "report-entry",
  text: "Retry fix committed; focused tests pass. Not merged.",
};
const reportLink = "cake://session/session-one?message=report-entry";
const work = [{ kind: "session" as const, sessionId: report.sessionId, title: "Investigation" }];

function fixture(complete: PiModels["Service"]["complete"]) {
  let persisted = defaultApplicationState();
  let writes = 0;
  const storage = Layer.succeed(
    ApplicationStorage,
    ApplicationStorage.of({
      load: () => Effect.succeed({ state: persisted, source: "current" as const }),
      save: (state) =>
        Effect.sync(() => {
          persisted = Schema.decodeUnknownSync(State)(JSON.parse(JSON.stringify(state)));
          writes++;
        }),
    }),
  );
  return {
    layer: Layer.mergeAll(
      ApplicationState.layer.pipe(Layer.provide(storage)),
      fakePiModels({ complete }),
      ProjectTodoReports.layer,
    ),
    persisted: () => persisted,
    writes: () => writes,
  };
}

const setup = Effect.fn("Test.setup")(function* () {
  yield* upsertProject("/project", "Project");
  yield* (yield* ApplicationState).transact((state) =>
    Effect.succeed({ ...state, utilityModel: model }),
  );
  return yield* todos.create("/project", {
    title: "Fix duplicate writes",
    description: "Retry handling identified as the cause; checking a fix.",
    associations: work,
  });
});

it.effect(
  "updates historical duplicate project/global owners without touching lifecycle, links or pending delivery",
  () => {
    const inputs: BoundedCompletionInput[] = [];
    const f = fixture((input) =>
      Effect.sync(() => {
        inputs.push(input);
        return "Retries no longer create duplicate writes. Check the fix with production traffic.";
      }),
    );
    return Effect.gen(function* () {
      const item = yield* setup();
      const global = yield* seedHistoricalTodo(CAKE_CHAT_TODO_SCOPE, {
        title: item.title,
        description: item.description,
        associations: work,
      });
      const unrelated = yield* todos.create("/project", {
        title: "Other topic",
        description: "Still investigating.",
      });
      yield* todos.mutateUser("/project", { _tag: "Select", selectedId: item.id });
      const before = yield* todos.list("/project");
      yield* updates.processReports([report]);
      const next = yield* todos.read("/project", item.id);
      expect(next.description).toBe(
        "Retries no longer create duplicate writes. Check the fix with production traffic.",
      );
      expect(next.revision).toBe(1);
      expect(next.state).toBe("open");
      expect(next.associations).toEqual(work);
      expect((yield* todos.list("/project")).pending).toEqual(before.pending);
      expect((yield* todos.list("/project")).selectedId).toBe(item.id);
      expect((yield* todos.read(CAKE_CHAT_TODO_SCOPE, global.id)).description).toBe(
        next.description,
      );
      expect(yield* todos.read("/project", unrelated.id)).toEqual(unrelated);
      expect(inputs).toHaveLength(2);
      expect(JSON.parse(inputs[0]!.context)).toEqual({
        title: item.title,
        currentDescription: item.description,
        newReports: [{ link: reportLink, text: report.text }],
      });
      expect(inputs[0]!.selection).toEqual({ ...model, fastMode: false });
      expect(inputs[0]!.timeoutMs).toBe(10_000);
      expect(inputs[0]!.instructions).toContain(PROJECT_TODO_SUMMARY_GUIDANCE);
      expect(inputs[0]!.instructions).toContain("Replace the snapshot rather than appending");
      expect(f.persisted().projects[0]?.todos?.items[0]?.description).toBe(next.description);
    }).pipe(Effect.provide(f.layer));
  },
);

it.effect(
  "unchanged summaries make no storage write; unlinked and done items make no model calls",
  () => {
    let calls = 0;
    const f = fixture((input) =>
      Effect.sync(() => {
        calls++;
        return JSON.parse(input.context).currentDescription;
      }),
    );
    return Effect.gen(function* () {
      const item = yield* setup();
      const writes = f.writes();
      yield* updates.processReports([report]);
      expect(f.writes()).toBe(writes);
      expect(yield* todos.read("/project", item.id)).toEqual(item);
      yield* updates.processReports([{ ...report, sessionId: "unrelated" }]);
      yield* todos.update("/project", { id: item.id, expectedRevision: 0, state: "done" });
      yield* updates.processReports([report]);
      expect(calls).toBe(1);
    }).pipe(Effect.provide(f.layer));
  },
);

it.effect(
  "matches a worker by public handle and parent, not the parent's session association",
  () => {
    let calls = 0;
    const f = fixture(() =>
      Effect.sync(() => {
        calls++;
        return "Worker found the cause; awaiting review.";
      }),
    );
    return Effect.gen(function* () {
      const parent = yield* setup();
      const worker = {
        parentSessionId: report.sessionId,
        handleId: "10000000-0000-4000-8000-000000000001",
      };
      const item = yield* todos.create("/project", {
        title: "Worker research",
        description: "Looking into the cause.",
        associations: [{ kind: "subagent", ...worker, title: "Research worker" }],
      });
      yield* updates.processReports([
        { ...report, subagent: { ...worker, parentSessionId: "another-parent" } },
      ]);
      expect(calls).toBe(0);
      yield* updates.processReports([{ ...report, subagent: worker }]);
      expect(calls).toBe(1);
      expect(yield* todos.read("/project", parent.id)).toEqual(parent);
      expect((yield* todos.read("/project", item.id)).state).toBe("open");
    }).pipe(Effect.provide(f.layer));
  },
);

it.effect.each<[output: string, expected: string]>([
  [
    "The [memory tools report](sessions/) lists three gaps.",
    "The memory tools report lists three gaps.",
  ],
  ["The [rebase check report] found no conflicts.", "The rebase check report found no conflicts."],
  [
    "Two fixes remain; see the [latest report](sessions/latest-report).",
    "Two fixes remain; see the latest report.",
  ],
  [
    "The [Home Screen report](https://medium.com/@writer/widgets-1a2b) recommends widgets.",
    "The Home Screen report recommends widgets.",
  ],
  ["See the [retry report](cake://session/session-one?message=invented).", "See the retry report."],
  [
    `Choose a fix from the [retry report](${reportLink}).`,
    `Choose a fix from the [retry report](${reportLink}).`,
  ],
  [
    "Retries are fixed; production traffic is unchecked.",
    "Retries are fixed; production traffic is unchecked.",
  ],
])("writes only links that Cake supplied: %s", ([output, expected]) => {
  const f = fixture(() => Effect.succeed(output));
  return Effect.gen(function* () {
    const item = yield* setup();
    yield* updates.processReports([
      { ...report, text: "Widgets fit best. Source: https://medium.com/@writer/widgets-1a2b" },
    ]);
    expect((yield* todos.read("/project", item.id)).description).toBe(expected);
  }).pipe(Effect.provide(f.layer));
});

it.effect("keeps a valid link from the current update only with the same target", () => {
  const plan = "cake://session/planner?message=plan";
  const outputs = [
    `Follow the [retry plan](${plan}) and [design](https://example.com/design); [notes](sessions/) remain.`,
    `Follow the [retry plan](cake://session/planner?message=other) next.`,
  ];
  const f = fixture(() => Effect.sync(() => outputs.shift() ?? ""));
  return Effect.gen(function* () {
    const { id } = yield* setup();
    yield* todos.update("/project", {
      id,
      expectedRevision: 0,
      description: `[Plan](${plan}), [design](https://example.com/design), [notes](sessions/).`,
    });
    yield* updates.processReports([report]);
    expect((yield* todos.read("/project", id)).description).toBe(
      `Follow the [retry plan](${plan}) and [design](https://example.com/design); notes remain.`,
    );
    yield* updates.processReports([report]);
    expect((yield* todos.read("/project", id)).description).toBe("Follow the retry plan next.");
  }).pipe(Effect.provide(f.layer));
});

it.effect("gives each report its own link, newest reports first when space runs out", () => {
  const inputs: BoundedCompletionInput[] = [];
  const f = fixture((input) =>
    Effect.sync(() => {
      inputs.push(input);
      return "Retries are fixed.";
    }),
  );
  const worker = {
    parentSessionId: report.sessionId,
    handleId: "10000000-0000-4000-8000-000000000001",
  };
  return Effect.gen(function* () {
    yield* upsertProject("/project", "Project");
    yield* (yield* ApplicationState).transact((state) =>
      Effect.succeed({ ...state, utilityModel: model }),
    );
    yield* todos.create("/project", {
      title: "Fix duplicate writes",
      description: "",
      associations: [...work, { kind: "subagent", ...worker, title: "Research worker" }],
    });
    yield* updates.processReports([
      { ...report, entryId: "dropped" },
      ...["a", "b"].map((entryId) => ({ ...report, entryId, text: "x".repeat(5_000) })),
      { sessionId: report.sessionId, text: "y".repeat(5_000) },
      { ...report, entryId: "answer", subagent: worker, text: "z".repeat(5_000) },
    ]);
    const { newReports } = JSON.parse(inputs[0]!.context);
    expect(newReports.map(({ link }: { link: string }) => link)).toEqual([
      "cake://session/session-one?message=a",
      "cake://session/session-one?message=b",
      "cake://session/session-one",
      `cake://subagent/session-one/${worker.handleId}?message=answer`,
    ]);
    expect(newReports.every(({ text }: { text: string }) => text.length === 4_000)).toBe(true);
  }).pipe(Effect.provide(f.layer));
});

it.effect("a user edit made during summarization wins over the older model result", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const f = fixture(() =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as("Old report summary."),
      ),
    );
    yield* Effect.gen(function* () {
      const item = yield* setup();
      const pending = yield* updates.processReports([report]).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* todos.update(
        "/project",
        { id: item.id, expectedRevision: 0, description: "User's newer finding." },
        true,
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(pending);
      expect((yield* todos.read("/project", item.id)).description).toBe("User's newer finding.");
    }).pipe(Effect.provide(f.layer));
  }),
);

it.effect.each(["", " ", "x".repeat(2049)])(
  "invalid summary %j leaves the current update intact",
  (output) => {
    const f = fixture(() => Effect.succeed(output));
    return Effect.gen(function* () {
      const item = yield* setup();
      yield* updates.processReports([report]);
      expect(yield* todos.read("/project", item.id)).toEqual(item);
    }).pipe(Effect.provide(f.layer));
  },
);

it.effect(
  "provider failure keeps the description and makes no retry or foreground fallback",
  () => {
    let calls = 0;
    const f = fixture(() => {
      calls++;
      return Effect.fail(new PiModelCompletionError({ message: "Offline" }));
    });
    return Effect.gen(function* () {
      const item = yield* setup();
      yield* updates.processReports([report]);
      expect(calls).toBe(1);
      expect(yield* todos.read("/project", item.id)).toEqual(item);
    }).pipe(Effect.provide(f.layer));
  },
);

it.effect(
  "the background queue accepts a report immediately and publishes its summary without chat delivery",
  () => {
    const f = fixture(() => Effect.succeed("Fix committed; awaiting merge."));
    return Effect.gen(function* () {
      const item = yield* setup();
      yield* updates.initialize();
      const updated = yield* (yield* ApplicationState).changes().pipe(
        Stream.filter(({ state }) => state.projects[0]?.todos?.items[0]?.revision === 1),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* updates.offer(report);
      yield* Fiber.join(updated);
      expect((yield* todos.read("/project", item.id)).description).toBe(
        "Fix committed; awaiting merge.",
      );
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);
