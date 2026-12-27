import { SessionManager } from "@earendil-works/pi-coding-agent";
import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  askProjectChat,
  finish,
  inProjectChat,
  lookUp,
  match,
  openSession,
  received,
  run,
  showTodo,
  shows,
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

it("explicit deletion erases only exclusively filed memories, including indexes, across replay and historical backfill", async () => {
  const { cake, id, sources } = await startWithOldSessions(birthday, {
    "Choose the gift": [gift, "A fine gift.", shared, "Blue it is."],
    "Order the cake": ["Gift table roses.", "Flowers ordered."],
  });
  await showTodo(cake, birthday);
  await inProjectChat(cake, price, "A fair gift price.");
  const saved = await lookUp(cake, "gift", shared);
  const erased = [gift, price, "Gift table roses."].map(
    (text) => match(saved.found, text).messageId,
  );
  const sharedId = match(saved.found, shared).messageId;
  for (const key of [...erased, sharedId]) expect(key, saved.found).toBeTruthy();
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
      // Force historical reconciliation. Suppression must not blacklist the native session.
      await cake.restart(async () => {
        SessionManager.open(sources.get("Choose the gift")!).appendMessage({
          role: "user",
          content: "New gift list after deletion.",
          timestamp: Date.parse("2026-01-09"),
        });
      });
      const resumed = await lookUp(cake, "gift", "New gift list after deletion.");
      expect(resumed.found).toContain("New gift list after deletion.");
      await finish(resumed.turn);
      await openSession(cake, "Choose the gift", "Blue it is.");
      await shows(gift);
      await openSession(cake, "Order the cake", "Flowers ordered.");
      await shows("Gift table roses.");
    }
    turn = await askProjectChat(cake);
    turn = await run(cake, turn, "memory.search", { query: "gift", limit: 50 });
    expect(received(turn)).toContain("Keep the gift receipts.");
    expect(match(received(turn), shared).messageId).toBe(sharedId);
    expect(received(turn)).not.toMatch(
      /telescope|ninety euros|table roses|fine gift|fair gift|birthday/i,
    );
    for (const input of [{ subjectId: id }, ...erased.map((messageId) => ({ messageId }))]) {
      turn = await run(cake, turn, "memory.read", input);
      expect(received(turn)).toMatch(
        /not found|no such|unknown (message|subject)|not available|does not exist/i,
      );
    }
    for (const query of ["gift flowers telescope", "gift ninety euros"]) {
      turn = await run(cake, turn, "memory.search", { query, limit: 50 });
      expect(received(turn)).toContain(shared);
      expect(received(turn)).not.toMatch(
        /telescope|ninety euros|table roses|fine gift|fair gift|flowers ordered|Blue it is/i,
      );
    }
    turn = await run(cake, turn, "memory.related", { messageId: sharedId });
    expect(received(turn)).toContain(subjectId);
    expect(received(turn)).not.toContain(id.slice(-8));
    await finish(turn);
  }
});
