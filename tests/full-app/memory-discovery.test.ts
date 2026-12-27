import { createRequire } from "node:module";
import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  askProjectChat,
  composer,
  dialogue,
  finish,
  inProjectChat,
  lookUp,
  match,
  received,
  run,
  saveOldSession,
  search,
  topicOf,
} from "./harness/memory";
import { newSession, openProjectChat } from "./harness/navigation";
import { type RunningCake, startCake } from "./harness/start-cake";

// Cake runs SQL in a separate process using its own executable. The development Node
// can lack SQLite setAuthorizer. Use the app's actual Electron-as-Node binary for that child.
async function withSql(projects = ["project"]) {
  const original = process.execPath;
  try {
    process.execPath = createRequire(import.meta.url)("electron") as string;
    return await startCake({ projects });
  } finally {
    process.execPath = original;
  }
}

type Turn = Awaited<ReturnType<RunningCake["model"]["nextTurn"]>>;
async function scopedSql(
  cake: RunningCake,
  turn: Turn,
  local: string,
  foreign: string,
  forbidden: string,
) {
  for (const id of [local, foreign]) expect(id).toMatch(/^m\d+$/);
  expect(local).not.toBe(foreign);
  // Probe both the direct table and the full-text projection with known IDs. A generic
  // query failure or empty/unauthorized result would also lose the positive control.
  for (const from of [
    "messages",
    "messages JOIN messages_fts ON messages.rowid=messages_fts.rowid",
  ]) {
    turn = await run(cake, turn, "memory.query", {
      sql: `SELECT messages.id, messages.text FROM ${from} WHERE messages.id IN ('${local}','${foreign}')`,
    });
    expect(received(turn)).toContain(local);
    expect(received(turn)).toContain("Public velvet noted.");
    expect(received(turn)).not.toContain(forbidden);
    expect(received(turn)).not.toMatch(new RegExp(`\\b${foreign}\\b`));
  }
  return turn;
}

it("keeps same-day namesakes separate and preserves message identity and links through rename, promotion and restart", async () => {
  const cake = await startCake({
    files: async (folders) => {
      saveOldSession(folders, "Wall colors", ["Cobalt north", "Cobalt north noted."]);
      saveOldSession(folders, "Wall colors", ["Cobalt south", "Cobalt south noted."]);
    },
  });
  let { turn, found } = await lookUp(cake, "cobalt", [
    "Cobalt north",
    "Cobalt south",
    "Cobalt north noted.",
    "Cobalt south noted.",
  ]);
  const north = topicOf(found, "Cobalt north"),
    south = topicOf(found, "Cobalt south");
  expect(north).not.toBe(south);
  const { messageId } = match(found, "Cobalt north noted.");
  expect(messageId).toBeTruthy();
  turn = await run(cake, turn, "memory.outline", {});
  for (const id of [north, south]) expect(received(turn)).toContain(id);
  turn = await run(cake, turn, "memory.link", { messageId, subjectId: south });
  turn = await run(cake, turn, "memory.rename-topic", {
    topicId: north,
    title: "North wall finish",
  });
  turn = await run(cake, turn, "memory.search", { query: "cobalt", subjectId: north });
  expect(received(turn)).toContain("North wall finish");
  expect(topicOf(received(turn), "Cobalt north")).toBe(north);
  turn = await run(cake, turn, "todos.promote-topic", {
    topicId: south,
    title: "Paint south wall",
  });
  expect(received(turn)).toContain("todoId");
  await finish(turn);
  await cake.restart();
  const todo = (await cake.savedState()).projects[0]!.todos!.items.find(
    (item) => item.title === "Paint south wall",
  )!;
  turn = await askProjectChat(cake);
  for (const subjectId of [north, todo.id.slice(-8)]) {
    turn = await run(cake, turn, "memory.read", { subjectId });
    expect(received(turn)).toContain(`${messageId} assistant`);
    expect(
      dialogue(received(turn)).filter((line) => line === "assistant: Cobalt north noted."),
    ).toHaveLength(1);
    if (subjectId === north) expect(received(turn)).not.toContain("Cobalt south");
    else expect(received(turn)).toContain("Cobalt south noted.");
  }
  turn = await run(cake, turn, "memory.related", { messageId });
  expect(received(turn)).toContain(north);
  expect(received(turn)).toContain(todo.id.slice(-8));
  await finish(turn);
});

it("respects project scope for discovery, direct IDs and writes; permanent chats can explicitly read another project", async () => {
  const cake = await startCake({ projects: ["north", "south"] });
  await openProjectChat(cake, "south");
  await inProjectChat(cake, "Marble south only.", "Marble in the south.");
  await openProjectChat(cake, "north");
  await inProjectChat(cake, "Marble north only.", "Marble in the north.");
  await cake.user.type(await composer("Message Project Chat"), "Compare finishes{Enter}");
  const local = await search(
    cake,
    await cake.model.nextTurn(),
    { query: "marble" },
    "Marble in the north.",
  );
  expect(local.found).toContain("Marble north only.");
  expect(local.found).not.toContain("Marble south only.");
  const other = await search(
    cake,
    local.turn,
    { project: "south", query: "marble" },
    "Marble in the south.",
  );
  const topicId = topicOf(other.found, "Marble south only.");
  const { messageId } = match(other.found, "Marble south only.");
  expect(messageId).toBeTruthy();
  await finish(other.turn);
  await cake.user.type(await newSession(cake, "north"), "North inspection{Enter}");
  let turn = await cake.model.nextTurn();
  expect(JSON.stringify(turn.messages)).not.toMatch(/Marble (north|south) only/);
  turn = await run(cake, turn, "memory.search", { query: "marble" });
  expect(received(turn)).toContain("Marble north only.");
  const localId = match(received(turn), "Marble north only.").messageId;
  for (const [command, input] of [
    ["memory.search", { query: "marble", project: "south" }],
    ["memory.read", { messageId }],
    ["memory.read", { subjectId: topicId }],
    ["memory.related", { messageId }],
    ["memory.outline", { project: "south" }],
    ["memory.health", { project: "south" }],
    ["memory.link", { messageId: localId, subjectId: topicId }],
    ["memory.set-subject", { topicId }],
  ] as const) {
    turn = await run(cake, turn, command, input);
    expect(received(turn), command).not.toMatch(/Marble south only|Marble in the south/);
    expect(received(turn), command).toMatch(
      /denied|not (?:found|allowed|available)|cannot|outside|no access|own project|unknown (?:message|topic|subject)/i,
    );
  }
  await finish(turn);
  await openProjectChat(cake, "south");
  await cake.user.type(await composer("Message Project Chat"), "Check files{Enter}");
  turn = await run(cake, await cake.model.nextTurn(), "memory.read", { subjectId: topicId });
  expect(received(turn)).toContain("Marble south only.");
  expect(received(turn)).not.toMatch(/Marble north only|North inspection/);
  await finish(turn);
});

it("limits a project session's SQL to its own project even with a foreign ID or explicit project selector", async () => {
  const cake = await withSql(["north", "south"]);
  await openProjectChat(cake, "south");
  await inProjectChat(cake, "Velvet south only.", "South velvet noted.");
  await openProjectChat(cake, "north");
  await inProjectChat(cake, "Velvet in public.", "Public velvet noted.");
  await cake.user.type(await composer("Message Project Chat"), "Compare fabrics{Enter}");
  const other = await search(
    cake,
    await cake.model.nextTurn(),
    { project: "south", query: "velvet" },
    "Velvet south only.",
  );
  const foreign = match(other.found, "Velvet south only.").messageId!;
  const local = await search(cake, other.turn, { query: "velvet" }, "Public velvet noted.");
  const id = match(local.found, "Public velvet noted.").messageId!;
  await finish(local.turn);
  await cake.user.type(await newSession(cake, "north"), "Check the fabric{Enter}");
  let turn = await scopedSql(cake, await cake.model.nextTurn(), id, foreign, "Velvet south only.");
  turn = await run(cake, turn, "memory.query", {
    project: "south",
    sql: `SELECT id,text FROM messages WHERE id='${foreign}'`,
  });
  expect(received(turn)).not.toContain("Velvet south only.");
  expect(received(turn)).toMatch(
    /denied|not (?:found|allowed|available)|cannot|outside|no access|own project|0 rows/i,
  );
  await finish(turn);
});

it("keeps private side-chat dialogue out of search, SQL and direct reads even with a known ID", async () => {
  const cake = await withSql();
  await openProjectChat(cake);
  await inProjectChat(cake, "Velvet in public.", "Public velvet noted.");
  await cake.user.type(
    await composer("Message Project Chat"),
    "/sidechat Velvet in private.{Enter}",
  );
  (await cake.model.nextTurn()).say("Private velvet noted.").end();
  const field = await composer("Reply to side chat");
  await cake.user.type(field, "Check this aside{Enter}");
  const own = await search(cake, await cake.model.nextTurn(), { query: "velvet" }, [
    "Velvet in private.",
    "Private velvet noted.",
  ]);
  const { messageId } = match(own.found, "Velvet in private.");
  expect(messageId, own.found).toBeTruthy();
  own.turn.say("Checked the aside.").end();
  await cake.user.click(await screen.findByRole("button", { name: "Close side chat" }));
  const main = await lookUp(cake, "velvet", ["Velvet in public.", "Public velvet noted."]);
  expect(main.found).toContain("Velvet in public.");
  expect(main.found).not.toMatch(/private/i);
  const checked = await scopedSql(
    cake,
    main.turn,
    match(main.found, "Public velvet noted.").messageId!,
    messageId!,
    "Velvet in private.",
  );
  const turn = await run(cake, checked, "memory.read", { messageId });
  expect(received(turn)).not.toContain("Velvet in private.");
  await finish(turn);
});

it("does not let one session refile another session's turn by ID", async () => {
  const cake = await startCake({
    files: async (folders) => {
      saveOldSession(folders, "Panel sizes", ["Panel width is nine.", "Nine noted."]);
    },
  });
  await cake.user.type(await newSession(cake), "Review panel sizes{Enter}");
  const saved = await search(
    cake,
    await cake.model.nextTurn(),
    { query: "panel" },
    "Panel width is nine.",
  );
  const subjectId = topicOf(saved.found, "Panel width is nine.");
  let turn = await run(cake, saved.turn, "memory.read", { subjectId });
  const turnId = /\bturn ([^,\s]+)/.exec(received(turn))?.[1];
  expect(turnId, received(turn)).toBeTruthy();
  turn = await run(cake, turn, "memory.set-subject", {
    turnIds: [turnId],
    newTopic: "Different panel sizes",
  });
  expect(received(turn)).toMatch(/denied|not (?:found|allowed)|cannot|outside|own|unknown turn/i);
  await finish(turn);
  const after = await lookUp(cake, "panel", "Panel width is nine.");
  expect(topicOf(after.found, "Panel width is nine.")).toBe(subjectId);
  await finish(after.turn);
});
