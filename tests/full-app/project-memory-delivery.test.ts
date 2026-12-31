import { expect, it } from "vitest";
import {
  askProjectChat,
  finish,
  launch,
  lookUp,
  match,
  onlyProgress,
  received,
  run,
  shows,
  showsInBackground,
  topicOf,
} from "./harness/memory";
import { startCake } from "./harness/start-cake";

it("indexes a Project Chat worker once through resume and quiet delivery without requiring blocking wait", async () => {
  const cake = await startCake();
  const start = await run(cake, await askProjectChat(cake), "memory.set-subject", {
    newTopic: "Mosaic inventory",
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
  expect(handleId).toBeTruthy();
  const denied = await run(cake, parent, "subagents.wait", { handleId });
  expect(received(denied)).toContain("Unknown Cake command: subagents.wait");
  denied.say("Counting started.").end();
  await shows("Counting started.");
  const progress = "Checking mosaic rows.";
  worker.think("Private estimate").say(progress);
  const answer = "Seven mosaic tiles.";
  (await run(cake, worker, "projects.list", {})).say(answer).end();
  const resume = await cake.model.nextTurn();
  expect(received(resume)).toContain(answer);
  const prompt = "Count mosaic borders.";
  const follow = await launch(
    cake,
    await onlyProgress(cake, resume),
    "subagents.follow-up",
    { handleId, prompt, continuation: "none" },
    prompt,
  );
  follow.parent.say("Borders requested.").end();
  await showsInBackground(cake, "Borders requested.");
  const quiet = "Two mosaic borders.";
  follow.worker.say(quiet).end();
  const expected = [task, progress, answer, prompt, quiet];
  const { turn, found } = await lookUp(cake, "mosaic", expected);
  const subjectId = topicOf(found, task);
  const read = await run(cake, turn, "memory.read", { subjectId });
  const history = received(read);
  expect(history).not.toMatch(/Private estimate|projects\.list|subagents\.wait/);
  let detail = read;
  for (const text of expected) {
    expect(topicOf(found, text)).toBe(subjectId);
    expect(history.split("\n").filter((line) => line.trim() === text)).toHaveLength(1);
    detail = await run(cake, detail, "memory.read", { messageId: match(found, text).messageId });
    expect(received(detail)).toContain("cake://subagent/");
    expect(received(detail)).toContain(`/${handleId}`);
  }
  await finish(detail);
});
