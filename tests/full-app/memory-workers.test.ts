import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fixtureAnswer } from "../fixtures/pi-model";
import { expect, it } from "vitest";
import {
  composer,
  askProjectChat,
  search,
  launch,
  finish,
  lookUp,
  match,
  onlyProgress,
  received,
  run,
  shows,
  showsInBackground,
  subjectOf,
  topicOf,
} from "./harness/memory";
import { newSession, openProjectChat } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

it("finds a subagent's assignment, follow-up, public progress and answers under the originating topic, once per source", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await cake.user.type(await composer("Message Project Chat"), "Inspect the mosaic{Enter}");
  const start = await run(cake, await cake.model.nextTurn(), "memory.set-subject", {
    newTopic: "Inspect the mosaic",
  });
  const task = "Count mosaic tiles.";
  const { parent, worker } = await launch(
    cake,
    start,
    "subagents.start",
    { task, continuation: "resume" },
    task,
  );
  const handleId = /"handleId":"([0-9a-f]{8})"/.exec(received(parent))?.[1];
  expect(handleId, received(parent)).toBeTruthy();
  parent.say("Inspection started.").end();
  await shows("Inspection started.");
  worker.think("Hidden mosaic guess").say("Checking mosaic rows.");
  (await run(cake, worker, "projects.list", {})).say("Seven mosaic tiles.").end();
  const resumed = await cake.model.nextTurn();
  expect(received(resumed)).toContain("Seven mosaic tiles.");
  const prompt = "Count mosaic borders.";
  const follow = await launch(
    cake,
    await onlyProgress(cake, resumed),
    "subagents.follow-up",
    { handleId, prompt, continuation: "resume" },
    prompt,
  );
  follow.parent.say("Border check started.").end();
  await showsInBackground(cake, "Border check started.");
  follow.worker.say("Two mosaic borders.").end();
  const done = await cake.model.nextTurn();
  expect(received(done)).toContain("Two mosaic borders.");
  done.say("Inspection complete.").end();
  // The parent forgot to show its result. Cake asks once, without replaying the report.
  const reminder = await cake.model.nextTurn();
  expect(received(reminder)).toContain("No user message and no new report");
  expect(received(reminder)).toContain(handleId);
  expect(received(reminder)).not.toContain("Two mosaic borders.");
  const topicId = /\btopic-[a-z0-9]+\b/.exec(received(start))?.[0];
  expect(topicId, received(start)).toBeTruthy();
  const result = await run(cake, reminder, "messages.show-result", { topicId });
  result.say("The mosaic has seven tiles and two borders.").end();
  await shows("The mosaic has seven tiles and two borders.");
  await showsInBackground(cake, "Inspection complete.");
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
      await onlyProgress(cake, report),
      "sessions.send",
      { sessionId, text: request, resultDelivery: "reply" },
      request,
    );
    pair.parent.say(`Reading ${i + 1} requested.`).end();
    pair.worker.say(answer).end();
    report = await cake.model.nextTurn();
    expect(received(report)).toContain(answer);
  }
  const gauge = (await cake.savedState()).projects[0]!.todos!.items.find(
    (item) => item.title === "Gauge check",
  );
  expect(gauge).toBeDefined();
  report.say("Readings complete.");
  const result = await run(cake, report, "messages.show-result", { todoId: gauge!.id });
  result.say("Both gauge readings were seven psi.").end();
  await shows("Both gauge readings were seven psi.");
  await showsInBackground(cake, "Readings complete.");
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

it("backfills a delegated to-do's child on restart and preserves source and identity across replay", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await cake.user.type(
    await composer("Message Project Chat"),
    "Arrange a roofing inspection{Enter}",
  );
  const prompt = "Inspect skylight seals.";
  const root = await launch(
    cake,
    await cake.model.nextTurn(),
    "sessions.create",
    {
      workspacePath: cake.folders.project(),
      title: "Roof inspection",
      prompt,
      newTodo: true,
      resultDelivery: "ignore",
    },
    prompt,
  );
  root.parent.say("Inspection started.").end();
  const task = "Measure skylight gaps.";
  const { parent, worker } = await launch(
    cake,
    root.worker,
    "sessions.create-child",
    {
      title: "Measure gaps",
      assignment: { description: "Measure gaps", body: task },
      resultDelivery: "ignore",
    },
    task,
  );
  const child = /"childSessionId":"([0-9a-f]{8})"/.exec(received(parent))?.[1];
  expect(child, received(parent)).toBeTruthy();
  worker.say("Skylight gaps are within tolerance.").end();
  parent.say("The roof inspection is complete.").end();
  await shows("Inspection started.");
  const todo = (await cake.savedState()).projects[0]!.todos!.items.find(
    (item) => item.title === "Roof inspection",
  )!;
  expect(todo).toBeDefined();
  const past = "Archived skylight measurement: six millimeters.";
  let entry = "";
  await cake.restart(async () => {
    const relative = (await readdir(cake.folders.piSessions, { recursive: true })).find((file) =>
      file.endsWith(`${child}.jsonl`),
    );
    expect(relative).toBeTruthy();
    const session = SessionManager.open(join(cake.folders.piSessions, relative!));
    session.appendMessage({
      role: "user",
      content: "Record the skylight width.",
      timestamp: Date.now(),
    });
    entry = session.appendMessage(fixtureAnswer(past));
  });
  let id: string | undefined;
  for (const replay of [false, true]) {
    if (replay) await cake.restart();
    const saved = await search(
      cake,
      await askProjectChat(cake),
      { subjectId: todo.id, query: "skylight" },
      [prompt, task, past],
    );
    const { messageId } = match(saved.found, past);
    if (replay) expect(messageId).toBe(id);
    id = messageId;
    const direct = await run(cake, saved.turn, "memory.read", { messageId });
    expect(received(direct)).toContain(`cake://session/${child}?message=${entry}`);
    const read = await run(cake, direct, "memory.read", { subjectId: todo.id });
    for (const text of [prompt, task, past])
      expect(
        received(read)
          .split("\n")
          .filter((line) => line.trim() === text),
      ).toHaveLength(1);
    const outline = await run(cake, read, "memory.outline", { subjectId: todo.id });
    expect(received(outline)).toContain(child);
    await finish(outline);
  }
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
