import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  askProjectChat,
  composer,
  launch,
  search,
  finish,
  inProjectChat,
  lookUp,
  match,
  openSession,
  received,
  run,
  showTodo,
  shows,
  showsInBackground,
  startWithOldSessions,
  topicOf,
} from "./harness/memory";
import { showTodos } from "./harness/navigation";
import type { RunningCake } from "./harness/start-cake";

const birthday = "Plan the birthday";
const gift = "The gift is a telescope.";
const price = "The gift may cost ninety euros.";
const shared = "Wrap the gift in blue.";

// One UI adapter: the confirmation must distinguish dropping the task from erasing dialogue.
async function remove(cake: RunningCake, choice: "cancel" | "keep" | "erase") {
  const item = await (await showTodos(cake)).findByRole("button", { name: birthday });
  await cake.user.pointer({ keys: "[MouseRight]", target: item });
  await cake.user.click(await screen.findByRole("menuitem", { name: /^delete/i }));
  const dialog = await screen.findByRole("alertdialog");
  const actions = within(dialog);
  const copy = dialog.textContent!;
  expect(copy).toContain(birthday);
  expect(copy).toMatch(/keep|retain/i);
  expect(copy).toMatch(/topic/i);
  expect(copy).toMatch(/session|transcript|histor/i);
  expect(copy).toMatch(/shared|linked elsewhere|other (?:topics|to-dos)/i);
  const erase = actions.getByRole<HTMLInputElement>("checkbox", { name: /memor/i });
  expect(erase.checked).toBe(false);
  if (choice === "erase") await cake.user.click(erase);
  await cake.user.click(
    actions.getByRole("button", { name: choice === "cancel" ? /cancel/i : /^delete/i }),
  );
  await waitFor(() => expect(dialog.isConnected).toBe(false));
  await waitFor(async () =>
    expect(
      (await cake.savedState()).projects[0]!.todos!.items.some((t) => t.title === birthday),
    ).toBe(choice === "cancel"),
  );
}

it.each(["cancel", "keep"] as const)(
  "delete to-do: %s preserves the original messages, source and identity",
  async (choice) => {
    const { cake, id } = await startWithOldSessions(birthday, {
      "Choose the gift": [gift, "A fine gift."],
    });
    await showTodo(cake, birthday);
    await inProjectChat(cake, price, "A fair gift price.");
    const before = await lookUp(cake, "gift", price);
    const { messageId } = match(before.found, price);
    expect(messageId, before.found).toBeTruthy();
    await finish(before.turn);
    await remove(cake, choice);
    await cake.restart();
    const after = await lookUp(cake, "gift", gift);
    expect(match(after.found, price).messageId).toBe(messageId);
    const subjectId = choice === "keep" ? topicOf(after.found, price) : id;
    const read = await run(cake, after.turn, "memory.read", { subjectId });
    for (const text of [birthday, price, gift, "A fine gift."])
      expect(received(read)).toContain(text);
    await finish(read);
    await openSession(cake, "Choose the gift", "A fine gift.");
    await shows(gift);
  },
);

it("retains a linked My Session's independent topic and message IDs after deleting the to-do with memories", async () => {
  const { cake, id } = await startWithOldSessions(birthday, {
    "Choose the gift": [gift, "A fine gift."],
  });
  const saved = await lookUp(cake, "gift", gift);
  const messageId = match(saved.found, gift).messageId!;
  let turn = await run(cake, saved.turn, "memory.related", { messageId });
  const topicId = /\btopic-[a-z0-9]+\b/.exec(received(turn))?.[0];
  expect(topicId, received(turn)).toBeTruthy();
  for (const subjectId of [topicId!, id]) {
    const scoped = await search(cake, turn, { query: "gift", subjectId }, gift);
    expect(match(scoped.found, gift).messageId).toBe(messageId);
    turn = await run(cake, scoped.turn, "memory.read", { subjectId });
    expect(received(turn)).toContain(`${messageId} user`);
    expect(received(turn)).toContain(gift);
  }
  await finish(turn);
  await remove(cake, "erase");
  await cake.restart();
  const after = await search(
    cake,
    await askProjectChat(cake),
    { query: "gift", subjectId: topicId! },
    gift,
  );
  expect(match(after.found, gift).messageId).toBe(messageId);
  expect(topicOf(after.found, gift)).toBe(topicId);
  turn = await run(cake, after.turn, "memory.related", { messageId });
  expect(received(turn)).toContain(topicId);
  expect(received(turn)).not.toContain(id.slice(-8));
  await finish(turn);
  await openSession(cake, "Choose the gift", "A fine gift.");
  await shows(gift);
});

it("erases exclusively filed delegated and chat dialogue, not independently linked content or native history, even on backfill", async () => {
  const { cake, id } = await startWithOldSessions(birthday, {});
  await showTodo(cake, birthday);
  await inProjectChat(cake, price, "A fair gift price.");
  // The first reply on a selected to-do runs in Focus. Delegate from Project Chat.
  await cake.user.click(await screen.findByRole("button", { name: "Exit Focus" }));
  await cake.user.type(await composer("Message Project Chat"), "Choose a present{Enter}");
  const { parent, worker } = await launch(
    cake,
    await cake.model.nextTurn(),
    "sessions.create",
    {
      workspacePath: cake.folders.project(),
      title: "Choose the present",
      prompt: gift,
      todoId: id,
      resultDelivery: "reply",
    },
    gift,
  );
  const short = /"sessionId":"([0-9a-f]{8})"/.exec(received(parent))?.[1];
  expect(short, received(parent)).toBeTruthy();
  parent.say("Selection started.").end();
  worker.say(shared);
  const conclusion = "The gift needs a padded case.";
  (await run(cake, worker, "projects.list", {})).say(conclusion).end();
  const report = await cake.model.nextTurn();
  expect(received(report)).toContain(conclusion);
  report.say("Selection complete.").end();
  await showsInBackground(cake, "Selection complete.");
  const association = (await cake.savedState()).projects[0]!.todos!.items.find(
    (item) => item.id === id,
  )!.associations.find((item) => item.kind === "session");
  expect(association?.sessionId.endsWith(short!)).toBe(true);
  const relative = (await readdir(cake.folders.piSessions, { recursive: true })).find((file) =>
    file.endsWith(`_${association!.sessionId}.jsonl`),
  );
  expect(relative).toBeTruthy();
  const path = join(cake.folders.piSessions, relative!);
  const saved = await search(cake, await askProjectChat(cake), { query: "gift", subjectId: id }, [
    gift,
    price,
    shared,
    conclusion,
  ]);
  const erased = [gift, price, conclusion].map((text) => match(saved.found, text).messageId!);
  const sharedId = match(saved.found, shared).messageId!;
  let turn = await run(cake, saved.turn, "memory.set-subject", {
    newTopic: "Party supplies checklist",
  });
  turn.say("Keep the gift receipts.").end();
  await shows("Keep the gift receipts.");
  const other = await lookUp(cake, "receipts", "Keep the gift receipts.");
  const subjectId = topicOf(other.found, "Keep the gift receipts.");
  turn = await run(cake, other.turn, "memory.link", { subjectId, messageId: sharedId });
  turn = await run(cake, turn, "memory.read", { subjectId });
  expect(received(turn)).toContain(shared);
  await finish(turn);
  await remove(cake, "erase");
  for (const replay of [false, true]) {
    if (replay) {
      await cake.restart(async () => {
        const native = await readFile(path, "utf8");
        for (const text of [gift, shared, conclusion]) expect(native).toContain(text);
        SessionManager.open(path).appendMessage({
          role: "user",
          content: "New gift list after deletion.",
          timestamp: Date.now(),
        });
      });
      const resumed = await lookUp(cake, "gift", "New gift list after deletion.");
      await finish(resumed.turn);
    }
    const visible = await lookUp(cake, "gift", [shared, "Keep the gift receipts."]);
    expect(match(visible.found, shared).messageId).toBe(sharedId);
    expect(visible.found).not.toMatch(/telescope|ninety euros|padded case|fair gift/i);
    turn = visible.turn;
    for (const input of [{ subjectId: id }, ...erased.map((messageId) => ({ messageId }))]) {
      turn = await run(cake, turn, "memory.read", input);
      expect(received(turn)).toMatch(
        /not found|no such|unknown (message|subject)|not available|does not exist/i,
      );
    }
    for (const query of ["gift padded telescope", "gift ninety euros"]) {
      turn = await run(cake, turn, "memory.search", { query, limit: 50 });
      expect(received(turn)).toContain(shared);
      expect(received(turn)).not.toMatch(/telescope|ninety euros|padded case|fair gift/i);
    }
    turn = await run(cake, turn, "memory.related", { messageId: sharedId });
    expect(received(turn)).toContain(subjectId);
    expect(received(turn)).not.toContain(id.slice(-8));
    await finish(turn);
  }
});
