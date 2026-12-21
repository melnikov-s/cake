import { expect, it } from "vitest";
import type { IntegrationObservation } from "../../../../src/integration-sdk";
import { trackRunningTurns } from "../../../../src/services/integrations/running-turns";

/** One open question, asked during whichever turns are running at that moment. */
function fixture(...submitted: string[]) {
  const accepted = new Map(submitted.map((id) => [id, {}]));
  let question: readonly string[] | undefined;
  let open = false;
  const turns = trackRunningTurns(accepted, (ended) => {
    if (question && ended(question)) open = false;
  });
  const snapshot = (streaming: boolean, activeTurnIds?: string[]): IntegrationObservation => ({
    type: "snapshot",
    snapshot: { messages: [], streaming, ...(activeTurnIds ? { activeTurnIds } : null) },
  });
  return {
    accepted,
    turns,
    ask() {
      question = turns.current();
      open = true;
    },
    working: (...ids: string[]) => turns.observe(snapshot(true, ids.length ? ids : undefined)),
    idle: () => turns.observe(snapshot(false)),
    settle: (turnId: string) =>
      turns.observe({ type: "settled", turnId, outcome: "failed", message: "Timed out" }),
    open: () => open,
  };
}

it("closes at the settlement itself, before Cake has handled it", () => {
  const f = fixture("one");
  f.working("one");
  f.ask();
  f.settle("one");
  expect(f.accepted.has("one")).toBe(true);
  expect(f.open()).toBe(false);
  // The next turn is not confused with the one still being handled.
  f.accepted.set("two", {});
  f.ask();
  f.working("two");
  expect(f.open()).toBe(true);
  f.settle("two");
  expect(f.open()).toBe(false);
});

it("waits for every turn that was running when the question was asked", () => {
  const f = fixture("one", "two");
  f.working("one", "two");
  f.ask();
  f.settle("one");
  expect(f.open()).toBe(true);
  f.settle("two");
  expect(f.open()).toBe(false);
});

it.each([
  { name: "names its running turns", ids: ["one"] },
  { name: "reports only that it is streaming", ids: [] },
])("is not affected by queued or steering input when the integration $name", ({ ids }) => {
  const f = fixture("one", "queued-before");
  f.turns.queue(["queued-before"]);
  f.working(...ids);
  f.ask();
  f.accepted.set("queued-after", {}).set("steer", {});
  f.turns.queue(["queued-before", "queued-after"]);
  f.settle("queued-after");
  f.settle("steer");
  expect(f.open()).toBe(true);
  // Queued work that runs next cannot keep a finished turn's question alive.
  f.settle("one");
  expect(f.open()).toBe(false);
});

it.each([
  { name: "settles it", finish: (f: ReturnType<typeof fixture>) => (f.idle(), f.settle("remote")) },
  { name: "only stops streaming", finish: (f: ReturnType<typeof fixture>) => f.idle() },
])("closes with a turn started outside Cake when the integration $name", ({ finish }) => {
  for (const ids of [["remote"], []]) {
    const f = fixture();
    f.working(...ids);
    f.ask();
    f.working(...ids);
    expect(f.open()).toBe(true);
    finish(f);
    expect(f.open()).toBe(false);
  }
});

it("keeps a question open while its integration never reports streaming", () => {
  const f = fixture("one");
  f.ask();
  f.idle();
  expect(f.open()).toBe(true);
  f.settle("one");
  expect(f.open()).toBe(false);
});

it("is not held open by a turn from before a restart that was never settled", () => {
  const f = fixture("interrupted", "one");
  f.working();
  f.ask();
  f.idle();
  f.settle("one");
  expect(f.open()).toBe(false);
});
