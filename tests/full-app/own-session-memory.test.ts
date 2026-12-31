import { resolve } from "node:path";
import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { projectChatId } from "../helpers/permanentChat";
import {
  chooseModel,
  newSession,
  openCakeChat,
  openProjectChat,
  openSettings,
  showSessions,
} from "./harness/navigation";
import { startCake } from "./harness/start-cake";

import {
  conversation,
  shows,
  showsInBackground,
  composer,
  onlyProgress,
  received,
  inSession,
  inProjectChat,
  startSession,
  openSession,
  run,
  search,
  lookUp,
  finish,
  match,
  subjectOf,
  link,
  topicOf,
  dialogue,
  saveOldSession,
  startWithOldSessions,
  showTodo,
} from "./harness/memory";

/** Cake's own example of an integration. It repeats what the user says. */
const echoPath = resolve("src/services/agent/skills/create-integration/minimal.ts");

it("does not add remembered dialogue to unrelated session or Project Chat prompts on restart", async () => {
  const cake = await startCake();
  await startSession(cake, "Compare hinges", "Which finish?");
  await inSession(cake, "Order beryllium hinges.", "Beryllium stock confirmed.");
  await cake.restart();
  await cake.user.type(await newSession(cake), "Choose handles{Enter}");
  const fresh = await cake.model.nextTurn();
  expect(JSON.stringify(fresh.messages)).not.toMatch(/beryllium/i);
  fresh.say("Which handles?").end();
  await shows("Which handles?");
  await openProjectChat(cake);
  await cake.user.type(await composer("Message Project Chat"), "What next?{Enter}");
  const prompt = await cake.model.nextTurn();
  expect(JSON.stringify(prompt.messages)).not.toMatch(/beryllium|Which handles\?/i);
  await finish(prompt);
});

it("still saves and finds what the user says in Project Chat", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await inProjectChat(cake, "The tap should be brass.", "Brass it is.");
  const { turn, found } = await lookUp(cake, "brass", ["The tap should be brass.", "Brass it is."]);
  const { line, messageId } = match(found, "The tap should be brass.");
  expect(line).toMatch(/^ {2}m\d+ user, /);
  expect(match(found, "Brass it is.").line).toMatch(/^ {2}m\d+ assistant, /);
  const read = await run(cake, turn, "memory.read", { messageId });
  expect(dialogue(received(read))).toEqual(["user: The tap should be brass."]);
  expect(received(read)).toMatch(link(projectChatId(cake.folders.project())));
  await finish(read);
});

it("saves what the user and the agent say in a session as they go, without tool calls and reasoning", async () => {
  const cake = await startCake();
  await cake.user.type(await newSession(cake), "Plan the kitchen{Enter}");
  const start = await cake.model.nextTurn();
  start.think("Perhaps walnut.").say("I will measure the walls first.");
  const working = await run(cake, start, "projects.list", {});

  const early = await lookUp(cake, "measure walls", "I will measure the walls first.");
  expect(early.found).toContain("I will measure the walls first.");
  await finish(early.turn);
  working.say("The walls are 3 meters long.").end();

  const late = await lookUp(cake, "walls meters", "The walls are 3 meters long.");
  expect(late.found).toContain("The walls are 3 meters long.");
  const subjectId = topicOf(late.found, "The walls are 3 meters long.");
  const read = await run(cake, late.turn, "memory.read", { subjectId });
  expect(dialogue(received(read))).toEqual([
    "user: Plan the kitchen",
    "assistant: I will measure the walls first.",
    "assistant: The walls are 3 meters long.",
  ]);
  expect(received(read)).not.toMatch(/walnut|projects\.list/);
  await finish(read);
});

it("saves a session of another integration too", async () => {
  const cake = await startCake();
  const { user } = cake;
  await openSettings(cake);
  await user.click(await screen.findByRole("button", { name: /^Integrations/ }));
  await user.type(await screen.findByLabelText("Integration path"), echoPath);
  await user.click(screen.getByRole("button", { name: "Install integration" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Confirm" }),
  );
  await screen.findByRole("button", { name: "Remove local-echo" });
  await user.click(screen.getByRole("button", { name: "Back to chat" }));

  await newSession(cake);
  await user.click(screen.getByRole("button", { name: "Model configuration" }));
  await user.click(await screen.findByRole("button", { name: "Change model" }));
  await chooseModel(cake, "Local echo");
  await user.type(await composer("Message"), "Plan the kitchen{Enter}");
  await shows("Echo: Plan the kitchen");

  const { turn, found } = await lookUp(cake, "kitchen", [
    "Plan the kitchen",
    "Echo: Plan the kitchen",
  ]);
  expect(match(found, "Plan the kitchen").line).toMatch(/^ {2}m\d+ user, /);
  expect(match(found, "Echo: Plan the kitchen").line).toMatch(/^ {2}m\d+ assistant, /);
  await finish(turn);
});

it("keeps each My Session under its own standalone topic", async () => {
  const cake = await startCake({
    files: async (folders) => {
      saveOldSession(folders, "Garden ideas", ["Where do the roses go?", "By the fence."]);
    },
  });
  await startSession(cake, "Plan the kitchen", "Gladly.");
  await inSession(cake, "The lamp hangs over the sink.", "Noted.");
  await openSession(cake, "Garden ideas", "By the fence.");
  await inSession(cake, "The lamp stands by the gate.", "Good spot.");

  const { turn, found } = await lookUp(cake, "lamp", [
    "The lamp hangs over the sink.",
    "The lamp stands by the gate.",
  ]);
  expect(found).toContain("The lamp stands by the gate.");
  expect(topicOf(found, "The lamp hangs over the sink.")).not.toBe(
    topicOf(found, "The lamp stands by the gate."),
  );
  await finish(turn);
});

it("files what follows under a new topic when the user changes the subject of a session", async () => {
  const cake = await startCake();
  await startSession(cake, "Plan the kitchen", "Gladly.");
  await inSession(cake, "The lamp hangs over the sink.", "A lamp for the sink.");
  await cake.user.type(await composer("Message"), "Now the garden: its lamp needs a timer.{Enter}");
  // The session's own agent notices, as Project Chat's agent does there.
  const moved = await run(cake, await cake.model.nextTurn(), "memory.set-subject", {
    newTopic: "Garden lights",
  });
  moved.say("The garden lamp gets a timer.").end();
  await shows("The garden lamp gets a timer.");
  await inSession(cake, "That lamp should be dim.", "A dim lamp it is.");

  const { turn, found } = await lookUp(cake, "lamp", "A dim lamp it is.");
  const kitchen = topicOf(found, "The lamp hangs over the sink.");
  for (const text of ["The lamp hangs over the sink.", "A lamp for the sink."])
    expect(topicOf(found, text), text).toBe(kitchen);
  for (const text of [
    "Now the garden: its lamp needs a timer.",
    "The garden lamp gets a timer.",
    "That lamp should be dim.",
    "A dim lamp it is.",
  ])
    expect(subjectOf(found, text), text).toMatch(/^topic topic-\S+ "Garden lights"/);
  await finish(turn);
});

it("shows Project Chat which session a message came from, with a link to it", async () => {
  let sessionId = "";
  const cake = await startCake({
    files: async (folders) => {
      sessionId = saveOldSession(folders, "Plan the kitchen", [
        "Choose the grout.",
        "Gladly.",
      ]).getSessionId();
    },
  });
  await openSession(cake, "Plan the kitchen", "Gladly.");
  await inSession(cake, "The grout is sage green.", "Sage green it is.");

  let { turn, found } = await lookUp(cake, "sage", [
    "The grout is sage green.",
    "Sage green it is.",
  ]);
  for (const [text, role] of [
    ["The grout is sage green.", "user"],
    ["Sage green it is.", "assistant"],
  ] as const) {
    const { line, messageId } = match(found, text);
    expect(line).toMatch(new RegExp(`^ {2}m\\d+ ${role}, .*Plan the kitchen`));
    turn = await run(cake, turn, "memory.read", { messageId });
    const ref = /cake:\/\/session\/[^\s,]+/.exec(received(turn))?.[0];
    expect(ref).toMatch(link(sessionId));
    expect(ref).toContain(`cake://session/${sessionId.slice(-8)}?message=`);
    turn = await run(cake, turn, "messages.read", { ref });
    expect(received(turn)).toContain(text);
  }
  await finish(turn);
});

it("keeps a session's messages out of Project Chat's conversation and context", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await cake.user.type(await composer("Message Project Chat"), "Which tiles do we like?{Enter}");
  const tiles = await run(cake, await cake.model.nextTurn(), "memory.set-subject", {
    newTopic: "Tile colors",
  });
  tiles.say("White ones.").end();
  await shows("White ones.");
  await startSession(cake, "Plan the kitchen", "Gladly.");
  await inSession(cake, "The grout is sage green.", "Sage green it is.");

  // Cake Chat sees that the messages are saved, so that Project Chat does not have to look.
  await openCakeChat(cake);
  await cake.user.type(await composer("Message Cake Chat"), "Look that up{Enter}");
  const saved = await search(
    cake,
    await cake.model.nextTurn(),
    { query: "sage", project: "project" },
    "Sage green it is.",
  );
  expect(saved.found).toContain("The grout is sage green.");
  expect(saved.found).toContain("Sage green it is.");
  await finish(saved.turn);

  await openProjectChat(cake);
  await cake.user.type(await composer("Message Project Chat"), "And the border?{Enter}");
  const turn = await cake.model.nextTurn();
  expect(JSON.stringify(turn.messages)).not.toMatch(/sage green/i);
  // The user's own session does not change what Project Chat is talking about.
  expect(received(turn)).toMatch(/Current subject: topic \S+ .*Tile colors/);
  turn.say("White too.").end();
  await shows("White too.");
  expect(conversation().queryByText(/sage green/i)).toBeNull();
  await cake.restart();
  await openProjectChat(cake);
  await shows("White too.");
  await shows("Which tiles do we like?");
  expect(conversation().queryByText(/sage green/i)).toBeNull();
});

it("shows in a to-do what was said in Project Chat and in the user's own session", async () => {
  const { cake } = await startWithOldSessions("Plan the kitchen", {
    "Plan the kitchen": ["The grout is sage green.", "Sage green it is."],
  });
  await showTodo(cake, "Plan the kitchen");
  await inProjectChat(cake, "The tap should be brass.", "Brass it is.");
  await shows("The tap should be brass.");
  await shows("The grout is sage green.");
  await shows("Sage green it is.");

  await cake.user.click(screen.getByRole("button", { name: "All messages" }));
  await shows("The tap should be brass.");
  expect(conversation().queryByText("The grout is sage green.")).toBeNull();
  await showTodo(cake, "Plan the kitchen");
  await shows("The tap should be brass.");
  await shows("The grout is sage green.");
  await shows("Sage green it is.");
  const [source] = await conversation().findAllByRole("link", { name: /Plan the kitchen/ });
  await cake.user.click(source!);
  await composer("Message");
  await shows("The grout is sage green.");
  expect(conversation().queryByText("The tap should be brass.")).toBeNull();
});

it("lets the agent of the user's own session search the same memory", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await inProjectChat(cake, "The oven door opens to the left.", "Noted.");
  await startSession(cake, "Plan the kitchen", "Gladly.");
  await inSession(cake, "The fridge door opens to the right.", "Noted too.");
  await newSession(cake);
  await cake.user.type(await composer("Message"), "Order the appliances{Enter}");

  const { turn, found } = await search(
    cake,
    await cake.model.nextTurn(),
    { query: "door opens", roles: ["user"] },
    "The fridge door opens to the right.",
  );
  expect(found).toContain("The oven door opens to the left.");
  expect(found).toContain("The fridge door opens to the right.");
  const { messageId } = match(found, "The fridge door opens to the right.");
  const read = await run(cake, turn, "memory.read", { messageId });
  expect(dialogue(received(read))).toEqual(["user: The fridge door opens to the right."]);
  await finish(read);
});

it("keeps what was said after the session is resolved and deleted", async () => {
  const cake = await startCake();
  await startSession(cake, "Plan the kitchen", "Gladly.");
  await inSession(cake, "The grout is sage green.", "Sage green it is.");
  const saved = await lookUp(cake, "sage", "Sage green it is.");
  expect(saved.found).toContain("The grout is sage green.");
  await finish(saved.turn);

  const sessions = await showSessions(cake);
  await cake.user.click(sessions.getByRole("button", { name: "Resolve Plan the kitchen" }));
  await cake.user.click(await sessions.findByRole("button", { name: /^Resolved sessions/ }));
  const resolved = await lookUp(cake, "sage", "The grout is sage green.");
  expect(resolved.found).toContain("The grout is sage green.");
  await finish(resolved.turn);

  const row = await sessions.findByRole("button", { name: /^Plan the kitchen/ });
  cake.system.menuChoices.push("Delete");
  cake.system.answer = () => 1;
  await cake.user.pointer({ keys: "[MouseRight]", target: row });
  await waitFor(() =>
    expect(sessions.queryByRole("button", { name: /^Plan the kitchen/ })).toBeNull(),
  );
  await cake.restart();
  const { turn, found } = await lookUp(cake, "sage", "The grout is sage green.");
  expect(found).toContain("Sage green it is.");
  const { messageId } = match(found, "The grout is sage green.");
  const read = await run(cake, turn, "memory.read", { messageId });
  expect(dialogue(received(read))).toEqual(["user: The grout is sage green."]);
  await finish(read);
});

it("includes the sessions there were before, from their first message", async () => {
  const texts = [
    "The grout is sage green.",
    "Sage green it is.",
    "And the tap is brass.",
    "Brass it is.",
  ];
  const { cake, id } = await startWithOldSessions("Plan the kitchen", {
    "Plan the kitchen": texts,
  });
  // The user has not opened the session.
  const { turn, found } = await lookUp(cake, "brass", "Brass it is.");
  expect(found).toContain("Brass it is.");
  const read = await run(cake, turn, "memory.read", { subjectId: id });
  expect(dialogue(received(read))).toEqual(
    texts.map((text, index) => `${index % 2 ? "assistant" : "user"}: ${text}`),
  );
  await finish(read);
});

it("keeps delegated dialogue and public progress without duplicating the assignment or report", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await cake.user.type(await composer("Message Project Chat"), "Have the walls checked{Enter}");
  (await cake.model.nextTurn())
    .call("cake", {
      command: "sessions.create",
      input: {
        workspacePath: cake.folders.project(),
        name: "Check the walls",
        initialPrompt: "Compare the paint samples.",
        newTodo: true,
        resultDelivery: "reply",
      },
    })
    .end();
  // Both agents work now, in either order.
  const turns = [await cake.model.nextTurn(), await cake.model.nextTurn()];
  const worker = turns.find((turn) => received(turn).includes("Compare the paint samples."))!;
  turns
    .find((turn) => turn !== worker)!
    .say("Started.")
    .end();
  worker.say("I open the first paint can.");
  (await run(cake, worker, "projects.list", {})).say("Ivory paint fits best.").end();
  const report = await cake.model.nextTurn();
  expect(received(report)).toContain("Ivory paint fits best.");
  (await onlyProgress(cake, report)).say("Good to know.").end();
  await showsInBackground(cake, "Good to know.");
  await cake.user.click(
    (await showSessions(cake)).getByRole("button", { name: /^Check the walls/ }),
  );
  await inSession(cake, "Does the ceiling need paint?", "The ceiling paint is fine.");
  await startSession(cake, "Paint the shelves", "The shelves need paint.");

  const { turn, found } = await lookUp(cake, "paint", [
    "The shelves need paint.",
    "I open the first paint can.",
    "The ceiling paint is fine.",
  ]);
  expect(found).toContain("I open the first paint can.");
  expect(match(found, "Compare the paint samples.").line).toContain('agent to "Check the walls"');
  expect(match(found, "Ivory paint fits best.").line).toContain('agent from "Check the walls"');
  const heading = subjectOf(found, "Compare the paint samples.");
  expect(heading).toMatch(/^open to-do /);
  const rows = await run(cake, turn, "memory.read", { subjectId: heading!.split(" ")[2] });
  expect(received(rows)).toContain("I open the first paint can.");
  for (const text of [
    "Ivory paint fits best.",
    "Compare the paint samples.",
    "Does the ceiling need paint?",
    "The ceiling paint is fine.",
  ])
    expect(received(rows).split(text)).toHaveLength(2);
  for (const [text, role] of [
    ["I open the first paint can.", "assistant"],
    ["Does the ceiling need paint?", "user"],
    ["The ceiling paint is fine.", "assistant"],
  ] as const) {
    expect(match(found, text).line).toContain(` ${role},`);
    expect(subjectOf(found, text)).toBe(heading);
  }
  await finish(rows);
  // This longest test here takes 5 seconds alone, nearly all of it CPU time, and took over
  // 60 on a busy Mac. A wait that hangs still fails after ten seconds.
}, 180_000);
