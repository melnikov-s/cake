/** @vitest-environment jsdom */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { problemReports } from "../../../src/renderer/diagnostics/problem-reports";
import {
  message,
  openConversationWindow,
  projectChatId,
  snapshot,
} from "./conversation-window-fixture";

// The fault for a part that is valid and still throws while it renders.
const faults = vi.hoisted(() => ({ skill: "", transcript: false }));
vi.mock("../../../src/renderer/components/skill-message", async (original) => {
  const actual = await original<typeof import("../../../src/renderer/components/skill-message")>();
  return {
    ...actual,
    SkillMessage(props: Parameters<typeof actual.SkillMessage>[0]) {
      if (props.part.content === faults.skill) throw new Error("The skill row is broken");
      return <actual.SkillMessage {...props} />;
    },
  };
});
vi.mock("../../../src/renderer/components/chat-transcript", async (original) => {
  const actual =
    await original<typeof import("../../../src/renderer/components/chat-transcript")>();
  return {
    ...actual,
    ChatTranscript(props: Parameters<typeof actual.ChatTranscript>[0]) {
      if (faults.transcript) throw new Error("The transcript is broken");
      return <actual.ChatTranscript {...props} />;
    },
  };
});

const kinds = [
  ["Project Chat", projectChatId],
  ["Cake Chat", CAKE_CHAT_SESSION_ID],
  ["Project Session", "task"],
] as const;

let logged: MockInstance<typeof console.error>;
let reported: MockInstance<typeof problemReports.report>;
beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  reported = vi.spyOn(problemReports, "report");
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
  });
});
afterEach(() => {
  cleanup();
  faults.skill = "";
  faults.transcript = false;
  vi.restoreAllMocks();
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
});

const problems = () =>
  reported.mock.calls.flatMap(([error, problem]) =>
    problem.kind === "conversation"
      ? [{ type: error instanceof Error ? error.name : "", ...problem }]
      : [],
  );

/** The list mounts rows in any DOM order; the index is their place in the transcript. */
const rowIndex = (element: Element) =>
  Number(
    element.closest("[data-transcript-item-index]")?.getAttribute("data-transcript-item-index"),
  );
const errorRows = () =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="transcript-item-error"]')].toSorted(
    (left, right) => rowIndex(left) - rowIndex(right),
  );

describe.each(kinds)("%s", (_kind, sessionId) => {
  it("shows an error in place of a repeated or unreadable item and keeps the rest", async () => {
    using chat = await openConversationWindow(sessionId);
    const saved = snapshot(sessionId, [
      message("one", "The first question", "user"),
      message("two", "The first answer"),
      message("two", "Another answer under the same ID"),
      { ...message("three", "An answer with a broken status"), status: "bogus" },
      message("four", "The last answer"),
    ]);
    await chat.publish({ snapshot: saved });

    expect(await screen.findByText("The first answer")).toBeDefined();
    expect(screen.getByText("The first question")).toBeDefined();
    expect(screen.getByText("The last answer")).toBeDefined();
    const rows = errorRows();
    expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual([
      "This message could not be shown",
      "This message could not be shown",
    ]);
    // Nothing is lost: the details name the item and hold what it says.
    expect(rows[0]!.textContent).toContain(`Conversation: ${sessionId}`);
    expect(rows[0]!.textContent).toContain("An earlier item has the same ID: two");
    expect(rows[0]!.textContent).toContain("Another answer under the same ID");
    expect(rows[1]!.textContent).toContain("An answer with a broken status");
    expect(
      [screen.getByText("The first answer"), ...rows, screen.getByText("The last answer")].map(
        rowIndex,
      ),
    ).toEqual([1, 2, 3, 4]);

    // Every later snapshot repeats the bad items. They are reported once.
    const expected = [
      { type: "RepeatedItemIdError", kind: "conversation", sessionId, partId: "two:repeat-2" },
      { type: "UnreadableItemError", kind: "conversation", sessionId, partId: "three" },
    ];
    expect(problems()).toEqual(expected);
    await chat.publish({ event: { _tag: "SnapshotUpdated", snapshot: saved } });
    expect(problems()).toEqual(expected);
    expect(errorRows()).toHaveLength(2);

    // A live update for the same item replaces the error.
    await chat.publish({
      event: { _tag: "PartUpdated", sessionId, part: message("three", "Now it is readable") },
    });
    expect(await screen.findByText("Now it is readable")).toBeDefined();
    expect(errorRows()).toHaveLength(1);
    await chat.sendsMessages();
  });

  it("contains an item that throws while it renders and shows its next version", async () => {
    faults.skill = "broken";
    using chat = await openConversationWindow(sessionId);
    const skill = (content: string) => ({
      id: "skill",
      entryId: "skill",
      kind: "skill",
      name: "review",
      content,
    });
    await chat.publish({
      snapshot: snapshot(sessionId, [
        message("one", "Before the broken row"),
        skill("broken"),
        message("two", "After the broken row"),
      ]),
    });

    expect(await screen.findByText("Before the broken row")).toBeDefined();
    expect(screen.getByText("After the broken row")).toBeDefined();
    const [row] = errorRows();
    expect(row!.textContent).toContain("This item could not be shown");
    expect(row!.textContent).toContain("The skill row is broken");
    expect(problems()).toEqual([
      { type: "Error", kind: "conversation", sessionId, partId: "skill" },
    ]);
    expect(screen.queryByText("The renderer crashed")).toBeNull();
    await chat.sendsMessages();

    await chat.publish({
      event: { _tag: "PartUpdated", sessionId, part: skill("fine") },
    });
    await waitFor(() => expect(errorRows()).toEqual([]));
  });

  it("keeps the last good chat when a snapshot fails and recovers with the next one", async () => {
    using chat = await openConversationWindow(sessionId);
    const good = [message("one", "The last good answer")];
    const broken = snapshot(sessionId, [...good, message("two", "Never applied")], {
      thinkingLevel: "impossible",
    });
    await chat.publish({ snapshot: snapshot(sessionId, good) });
    expect(await screen.findByText("The last good answer")).toBeDefined();

    // The same failure many times over: one notice, one report and no new subscription.
    for (let count = 0; count < 5; count++) {
      await chat.publish({ event: { _tag: "SnapshotUpdated", snapshot: broken } });
      await chat.publish({ event: { _tag: "StreamingChanged", sessionId, streaming: false } });
    }
    expect(screen.getByText("The last good answer")).toBeDefined();
    expect(screen.queryByText("Never applied")).toBeNull();
    expect(screen.getAllByText("This chat is not up to date")).toHaveLength(1);
    expect(chat.root.toastStore.toasts).toEqual([]);
    expect(problems()).toMatchObject([{ kind: "conversation", sessionId }]);
    expect(
      logged.mock.calls.filter(([text]) =>
        String(text).startsWith(`[cake] Conversation problem in ${sessionId}`),
      ),
    ).toHaveLength(1);
    expect(
      chat.observe.mock.calls.filter(([target]) => target.sessionId === sessionId),
    ).toHaveLength(1);
    await chat.sendsMessages();

    await chat.publish({
      event: {
        _tag: "SnapshotUpdated",
        snapshot: snapshot(sessionId, [...good, message("two", "Applied after all")]),
      },
    });
    expect(await screen.findByText("Applied after all")).toBeDefined();
    expect(screen.queryByText("This chat is not up to date")).toBeNull();
  });

  it("opens with the first snapshot that applies after one that failed", async () => {
    using chat = await openConversationWindow(sessionId);
    await chat.publish({ snapshot: snapshot(sessionId, [], { thinkingLevel: "impossible" }) });
    expect(await screen.findByText("Could not open chat")).toBeDefined();
    await chat.sendsMessages();
    await chat.publish({
      event: {
        _tag: "SnapshotUpdated",
        snapshot: snapshot(sessionId, [message("one", "Opened by itself")]),
      },
    });
    expect(await screen.findByText("Opened by itself")).toBeDefined();
    expect(screen.queryByText("Could not open chat")).toBeNull();
  });
});

it("keeps the composer when the whole transcript throws, and other chats work", async () => {
  using chat = await openConversationWindow(projectChatId);
  await chat.publish({ snapshot: snapshot(projectChatId, [message("one", "Project answer")]) });
  faults.transcript = true;
  await chat.show(CAKE_CHAT_SESSION_ID);
  await chat.show(projectChatId);
  expect(await screen.findByText("The messages could not be shown")).toBeDefined();
  expect(screen.queryByText("The renderer crashed")).toBeNull();
  await chat.sendsMessages();

  faults.transcript = false;
  await chat.show(CAKE_CHAT_SESSION_ID);
  await chat.publish(
    { snapshot: snapshot(CAKE_CHAT_SESSION_ID, [message("one", "Cake answer")]) },
    CAKE_CHAT_SESSION_ID,
  );
  expect(await screen.findByText("Cake answer")).toBeDefined();
  expect(screen.queryByText("The messages could not be shown")).toBeNull();
});

it("retries a transcript that threw when the user asks for it", async () => {
  faults.transcript = true;
  using chat = await openConversationWindow(projectChatId);
  const notice = (await screen.findByText("The messages could not be shown")).closest<HTMLElement>(
    '[role="alert"]',
  )!;
  faults.transcript = false;
  await chat.user.click(within(notice).getByRole("button", { name: "Try again" }));
  await chat.publish({ snapshot: snapshot(projectChatId, [message("one", "Back again")]) });
  expect(await screen.findByText("Back again")).toBeDefined();
});
