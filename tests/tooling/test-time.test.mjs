import assert from "node:assert/strict";
import test from "node:test";
import { timingFindings } from "../../scripts/test-time.mjs";

const scan = (source) =>
  timingFindings("tests/helpers/fixture.ts", source).map(({ line, kind }) => [line, kind]);

test("flags fixed sleeps and indirect timers in test helpers", () => {
  assert.deepEqual(
    scan(`import { setTimeout as wait } from "node:timers/promises";
import { Effect as E } from "effect";
const { sleep: pause } = E;
await wait(100);
const delay = globalThis.setTimeout;
new Promise(resolve => delay(resolve, 200));
page.waitForTimeout(1);
E.delay("1 second");
pause("1 second");
window.setInterval(refresh, 50);`),
    [4, 6, 7, 8, 9, 10].map((line) => [line, "wait"]),
  );
});

test("checks polling and deadlines without interpreting comments or strings", () => {
  assert.deepEqual(
    scan(`async function* program(){while (!done) await Promise.resolve();
while (!done) yield* Effect.yieldNow;
for (;;) await new Promise(done => setTimeout(done, 5));
expect(Date.now() - started).toBeLessThan(500);
while (performance.now() < deadline) work();
Effect.repeat(Schedule.spaced("10 millis"));
const label = "setTimeout()"; // Effect.sleep("2 seconds")
}`),
    [
      [1, "poll"],
      [2, "poll"],
      [3, "poll"],
      [4, "clock"],
      [5, "clock"],
      [6, "poll"],
    ],
  );
});

test("follows common delay wrappers, timer modules and clock measurements", () => {
  assert.deepEqual(
    scan(`import * as Fx from "effect";
const {setTimeout: postpone}=require("node:timers/promises");
await postpone(1);
await pause(34);
await wait(77);
yield* Fx.Effect.sleep("2 seconds");
const t0=performance.now();
const t1=performance.now();
const elapsed=t1-t0;
const later=performance.now()-t0;`),
    [
      [3, "wait"],
      [4, "wait"],
      [5, "wait"],
      [6, "wait"],
      [9, "clock"],
      [10, "clock"],
    ],
  );
});

test("checks scheduler polling in promise executors, not unrelated callbacks", () => {
  assert.deepEqual(
    scan(`import { scheduler as nodeClock } from "node:timers/promises";
while (!done) await new Promise(resolve => setImmediate(resolve));
await nodeClock.wait(50);
while (!done) onUpdate(() => setImmediate(render));`),
    [
      [2, "poll"],
      [3, "wait"],
    ],
  );
});

test("allows event synchronization, virtual time and bounded hang guards", () => {
  assert.deepEqual(
    scan(`yield* TestClock.adjust("30 seconds");
await vi.advanceTimersByTimeAsync(300);
yield* task.pipe(Effect.timeout("1 minute"));
while (!ready) yield* Queue.take(changes);
await expect.poll(() => page.title()).toBe("Ready");
const created = Date.now();
expect(created).toBeDefined();
await child.exited;`),
    [],
  );
});

test("flags stale exceptions when a wait was replaced or moved", () => {
  assert.deepEqual(
    scan(`// test-time: process — Waiting for a file from the external worker.
await worker.finished;
await delay(20);`),
    [
      [1, "unused"],
      [3, "wait"],
    ],
  );
});

test("an exception needs a category and a local explanation and does not cover a second wait", () => {
  for (const kind of ["virtual", "process", "measurement", "watchdog"]) {
    assert.deepEqual(
      scan(`// test-time: ${kind} — This one line controls the fixture clock.
await Effect.sleep(1);
await Effect.sleep(2);`),
      [[3, "wait"]],
    );
  }
  assert.deepEqual(
    scan(`// test-time: skip — Just awaiting the test.
await delay(100);
// test-time: virtual — ok
await delay(200);`),
    [
      [2, "wait"],
      [4, "wait"],
    ],
  );
});
