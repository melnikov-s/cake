import { expect, it } from "vitest";
import {
  composer,
  finish,
  lookUp,
  match,
  received,
  run,
  shows,
  subjectOf,
  topicOf,
} from "./harness/memory";
import { newSession, openProjectChat } from "./harness/navigation";
import { type RunningCake, startCake } from "./harness/start-cake";

type Turn = Awaited<ReturnType<RunningCake["model"]["nextTurn"]>>;
// The worker can reach the provider before or after its parent's tool result.
async function launch(cake: RunningCake, turn: Turn, command: string, input: object, task: string) {
  const first = await run(cake, turn, command, input);
  if (first.messages.at(-1)?.role === "tool")
    expect(received(first)).not.toMatch(/unknown cake command|invalid input|not supported/i);
  const next = await cake.model.nextTurn();
  const [parent, worker] =
    first.messages.at(-1)?.role === "tool" ? ([first, next] as const) : ([next, first] as const);
  expect(received(worker)).toContain(task);
  return { parent, worker };
}

it("finds a subagent's assignment, follow-up, public progress and answers under the originating topic, once per source", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await cake.user.type(await composer("Message Project Chat"), "Inspect the mosaic{Enter}");
  const start = await run(cake, await cake.model.nextTurn(), "memory.set-subject", {
    newTopic: "Inspect the mosaic",
  });
  const task = "Count mosaic tiles.";
  const { parent, worker } = await launch(cake, start, "subagents.start", { task }, task);
  const handleId = /"handleId":"([0-9a-f]{8})"/.exec(received(parent))?.[1];
  expect(handleId, received(parent)).toBeTruthy();
  worker.think("Hidden mosaic guess").say("Checking mosaic rows.");
  (await run(cake, worker, "projects.list", {})).say("Seven mosaic tiles.").end();
  const waited = await run(cake, parent, "subagents.wait", { handleId });
  const prompt = "Count mosaic borders.";
  const follow = await launch(cake, waited, "subagents.follow-up", { handleId, prompt }, prompt);
  follow.worker.say("Two mosaic borders.").end();
  const done = await run(cake, follow.parent, "subagents.wait", { handleId });
  done.say("Inspection complete.").end();
  await shows("Inspection complete.");
  const { turn, found } = await lookUp(cake, "mosaic", "Two mosaic borders.");
  const subjectId = topicOf(found, "Inspect the mosaic");
  expect(found).toContain("Two mosaic borders.");
  let read = await run(cake, turn, "memory.read", { subjectId });
  const history = received(read);
  expect(history).not.toMatch(/Hidden mosaic|projects\.list|subagents\.wait/);
  for (const text of [
    task,
    "Checking mosaic rows.",
    "Seven mosaic tiles.",
    prompt,
    "Two mosaic borders.",
  ]) {
    expect(
      history.split("\n").filter((line) => line.trim() === text),
      history,
    ).toHaveLength(1);
    const { line, messageId } = match(found, text);
    expect(line).toMatch(/ (agent|assistant)\b/);
    expect(messageId).toBeTruthy();
    read = await run(cake, read, "memory.read", { messageId });
    expect(received(read)).toContain(`/${handleId}`);
    expect(received(read)).toContain("cake://subagent/");
  }
  read = await run(cake, read, "memory.outline", { subjectId });
  expect(received(read)).toContain(handleId);
  await finish(read);
});

it("counts two intentional identical agent requests and replies, not their handoff copies", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await cake.user.type(await composer("Message Project Chat"), "Arrange two readings{Enter}");
  const first = "Calibrate the gauge.";
  const { parent, worker } = await launch(
    cake,
    await cake.model.nextTurn(),
    "sessions.create",
    {
      workspacePath: cake.folders.project(),
      title: "Gauge check",
      prompt: first,
      newTodo: true,
      resultDelivery: "reply",
    },
    first,
  );
  const sessionId = /"sessionId":"([0-9a-f]{8})"/.exec(received(parent))?.[1];
  expect(sessionId, received(parent)).toBeTruthy();
  parent.say("Starting calibration.").end();
  const calibration = "The gauge is calibrated and ready for both readings.";
  worker.say(calibration).end();
  let report = await cake.model.nextTurn();
  expect(received(report)).toContain(calibration);
  const request = "Read the gauge.",
    answer = "The gauge reads seven pounds per square inch.";
  for (let i = 0; i < 2; i++) {
    const pair = await launch(
      cake,
      report,
      "sessions.send",
      { sessionId, text: request, resultDelivery: "reply" },
      request,
    );
    pair.parent.say(`Reading ${i + 1} requested.`).end();
    pair.worker.say(answer).end();
    report = await cake.model.nextTurn();
    expect(received(report)).toContain(answer);
  }
  report.say("Readings complete.").end();
  await shows("Readings complete.");
  const { turn, found } = await lookUp(cake, "gauge", answer);
  const heading = subjectOf(found, first);
  expect(heading, found).toMatch(/^open to-do /);
  const read = await run(cake, turn, "memory.read", { subjectId: heading!.split(" ")[2] });
  const history = received(read);
  for (const text of [request, answer])
    expect(
      history.split("\n").filter((line) => line.trim() === text),
      history,
    ).toHaveLength(2);
  expect(history.match(/^a\d+ agent to /gm)).toHaveLength(3);
  expect(history.match(/^a\d+ agent from /gm)).toHaveLength(3);
  await finish(read);
});

it("discovers the child independently from its parent without importing copied context or delivery notices", async () => {
  const cake = await startCake();
  await cake.user.type(await newSession(cake), "Parent skylight request{Enter}");
  const task = "Check skylight fasteners.";
  const { parent, worker } = await launch(
    cake,
    await cake.model.nextTurn(),
    "sessions.create-child",
    {
      title: "Roof check",
      assignment: { description: "Fastener check", body: task },
      resultDelivery: "ignore",
    },
    task,
  );
  const child = /"childSessionId":"([0-9a-f]{8})"/.exec(received(parent))?.[1];
  expect(child, received(parent)).toBeTruthy();
  worker.say("Checking skylight screws.");
  (await run(cake, worker, "projects.list", {})).say("Skylight screws are tight.").end();
  parent.say("Inspection scheduled.").end();
  await shows("Inspection scheduled.");
  const { turn, found } = await lookUp(cake, "skylight", "Skylight screws are tight.");
  const subjectId = topicOf(found, "Parent skylight request");
  let read = await run(cake, turn, "memory.read", { subjectId });
  const history = received(read);
  for (const text of [
    "Parent skylight request",
    task,
    "Checking skylight screws.",
    "Skylight screws are tight.",
  ])
    expect(
      history.split("\n").filter((line) => line.trim() === text),
      history,
    ).toHaveLength(1);
  expect(history).not.toMatch(
    /session_relationship|resultDelivery|worktree_instructions|projects\.list|system reminder/i,
  );
  const { messageId, line } = match(found, "Checking skylight screws.");
  expect(line).toContain("assistant");
  read = await run(cake, read, "memory.read", { messageId });
  expect(received(read)).toContain(`cake://session/${child}?message=`);
  read = await run(cake, read, "memory.outline", { subjectId });
  expect(received(read)).toContain(child);
  await finish(read);
});
