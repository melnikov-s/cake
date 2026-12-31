/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { ScheduledMessage } from "../../../src/contracts/scheduled-messages/scheduled-message-data";
import type { TriggerState } from "../../../src/contracts/triggers/trigger-data";
import type { Client } from "../../../src/renderer/client/Client";
import { CakeChatSurface } from "../../../src/renderer/components/cake-chat-surface";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { applyScheduledMessageUpdate } from "../../../src/renderer/reducers/ScheduledMessageReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const chatId = `project-chat:${"a".repeat(64)}`;
const now = "2026-10-21T22:00:00.000Z";
const claude = { id: "claude", name: "Claude" };
const chatGpt = { id: "openai-codex", name: "ChatGPT" };
const presets = [
  {
    id: "50000000-0000-4000-8000-000000000001",
    name: "Claude",
    integration: "claude",
    provider: "claude",
    modelId: "opus",
    thinkingLevel: "off" as const,
    fastMode: false,
  },
  {
    id: "50000000-0000-4000-8000-000000000002",
    name: "GPT",
    provider: "openai-codex",
    modelId: "gpt",
    thinkingLevel: "high" as const,
    fastMode: false,
  },
];
const model = ({ name: _, id, ...rest }: (typeof presets)[number]) => ({ ...rest, preset: { id } });
const uuid = (index: number) => `8de1a807-dc99-49ee-8d35-7a3ed20bef0${index}`;
const waiting = (index: number, fields: Partial<ScheduledMessage>): ScheduledMessage => ({
  id: uuid(index),
  targetSessionId: chatId,
  createdAt: `2026-10-21T21:0${index}:00.000Z`,
  ...fields,
});

function renderChat(messages: readonly ScheduledMessage[] = []) {
  let revision = 1;
  const schedule = vi.fn<Client["scheduledMessages"]["schedule"]>(async ({ targetSessionId }) => ({
    ...waiting(9, { text: "Set", sendAt: "2026-10-22T10:00:00.000Z" }),
    targetSessionId,
  }));
  const cancel = vi.fn<Client["scheduledMessages"]["cancel"]>(async (id) =>
    applyScheduledMessageUpdate(catalog, {
      _tag: "Event",
      revision: ++revision,
      event: { _tag: "Removed", id },
    }),
  );
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: [
      sessionSummary({ sessionId: "one", title: "Fix the parser", projectPath: "/project" }),
      sessionSummary({ sessionId: "two", title: "Write the docs", projectPath: "/project" }),
    ],
    client: {
      artifacts: { effective: async () => [] },
      electron: { setFullscreenSurfaceOpen: async () => undefined },
      scheduledMessages: { schedule, cancel, plans: async () => [claude, chatGpt] },
    },
  });
  fixture.root.settingsStore.applyApplicationState(1, {
    ...defaultApplicationState(),
    modelPresets: presets,
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: chatId, title: "Chat", projectPath: "/project" }],
  });
  const chat = fixture.root.cakeChatCollectionStore.registry.load(chatId);
  fixture.root.cakeChatCollectionStore.sessionLayoutStore.showSession(chatId);
  fixture.root.navigationStore.selectCakeChat(chatId);
  applyConversationUpdate(chat.model, {
    _tag: "Snapshot",
    revision: 1,
    snapshot: {
      sessionId: chatId,
      sessionFile: "/chat.sqlite",
      parts: [],
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      diagnostics: [],
      commands: [],
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    },
  });
  const catalog = fixture.models.scheduledMessageCatalog(chatId);
  applyScheduledMessageUpdate(catalog, { _tag: "Snapshot", revision, messages });
  const view = render(
    <StoreProvider store={fixture.root}>
      <StoreProvider store={fixture.root.fullscreenSurfaceStore}>
        <CakeChatSurface />
      </StoreProvider>
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    schedule,
    cancel,
    update: (message: ScheduledMessage) =>
      act(() =>
        applyScheduledMessageUpdate(catalog, {
          _tag: "Event",
          revision: ++revision,
          event: { _tag: "Upserted", message },
        }),
      ),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(now);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const openSchedules = () =>
  fireEvent.click(screen.getByRole("button", { name: /^\d+ scheduled$/ }));
const rows = () =>
  within(screen.getByRole("list", { name: "Scheduled messages" })).getAllByRole("listitem");
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

describe("messages that wait for an event", () => {
  const resetsAt = "2026-10-21T22:30:00.000Z";
  const onGpt = waiting(1, {
    text: "Continue this work.",
    model: model(presets[1]!),
    trigger: { condition: { _tag: "PlanLimitHit", plan: claude }, state: {} },
  });
  const backToClaude = waiting(2, {
    model: model(presets[0]!),
    trigger: {
      condition: { _tag: "PlanLimitReset", plan: claude },
      state: { expectedAt: resetsAt },
    },
  });
  const check = waiting(3, {
    text: "Read the review",
    trigger: {
      condition: {
        _tag: "Check",
        script: "gh pr view 12 --json reviews",
        directory: "/project",
        everySeconds: 300,
      },
      state: {
        check: {
          nextRunAt: "2026-10-21T22:03:00.000Z",
          lastRunAt: "2026-10-21T21:58:00.000Z",
          failure: "gh: command not found",
          failures: 2,
        },
      },
      repeat: true,
      until: "2026-10-23T17:00:00.000Z",
    },
  });
  const timed = waiting(4, { text: "Check the deploy", sendAt: "2026-10-21T22:12:00.000Z" });

  it("lists both kinds with what sets each off", () => {
    using _fixture = renderChat([check, backToClaude, onGpt, timed]);
    openSchedules();
    expect(rows().map((row) => row.textContent)).toEqual([
      "Check the deployin 12:00",
      "Continue this work on GPTwhen Claude hits its limit",
      `Switch back to Claudewhen Claude’s limit resets, about ${clock(resetsAt)}`,
      `Read the revieweach timewhen a check finds somethingRuns every 5m next run in 3:00 last ${clock("2026-10-21T21:58:00.000Z")} Failing: gh: command not found`,
    ]);
  });

  it("opens a check with its script and failure, and cancels it", async () => {
    using fixture = renderChat([check, onGpt]);
    openSchedules();
    await fixture.user.click(
      screen.getByRole("button", { name: "View scheduled message: Read the review" }),
    );
    const detail = await screen.findByRole("dialog");
    expect(within(detail).getByText("gh pr view 12 --json reviews")).toBeTruthy();
    expect(within(detail).getByText("gh: command not found")).toBeTruthy();
    expect(within(detail).getByText("/project")).toBeTruthy();
    expect(detail.textContent).toContain("Gives up");
    await fixture.user.click(within(detail).getByRole("button", { name: /exit fullscreen/i }));
    await fixture.user.click(
      screen.getByRole("button", { name: "Cancel scheduled message: Read the review" }),
    );
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(fixture.cancel).toHaveBeenCalledWith(check.id, expect.anything());
  });

  it("says why something due is held, and forgets it once it is not", () => {
    using fixture = renderChat([timed]);
    openSchedules();
    fixture.update({ ...timed, sendAt: now, hold: { plan: claude, until: resetsAt } });
    expect(rows()[0]?.textContent).toContain(`Claude is out until about ${clock(resetsAt)}`);
    fixture.update({
      ...timed,
      sendAt: now,
      hold: { plan: claude, until: resetsAt, refused: true },
    });
    expect(rows()[0]?.textContent).toContain(`Claude still refuses, next try ${clock(resetsAt)}`);
    fixture.update(timed);
    expect(rows()[0]?.textContent).toContain("in 12:00");
  });

  it("says that a check is paused after it kept finding something", () => {
    using _fixture = renderChat([
      waiting(1, {
        text: "Look",
        trigger: {
          condition: { _tag: "Check", script: "date", directory: "/project", everySeconds: 60 },
          state: { check: { nextRunAt: now, lastRunAt: now, streak: 3, firedOutput: "x" } },
          repeat: true,
        },
      }),
    ]);
    openSchedules();
    expect(rows()[0]?.textContent).toContain("paused until a run finds nothing");
  });
});

describe("the time left", () => {
  const open = (name: string) => {
    openSchedules();
    fireEvent.click(screen.getByRole("button", { name: `View scheduled message: ${name}` }));
    return screen.getByRole("dialog");
  };
  const pass = (seconds: number) => act(() => vi.advanceTimersByTime(seconds * 1_000));
  const left = (detail: HTMLElement) => within(detail).queryByRole("timer")?.textContent;
  const row = () =>
    within(screen.getByRole("list", { name: "Scheduled messages", hidden: true })).getByRole(
      "listitem",
      { hidden: true },
    ).textContent;

  it("counts down to a message that is sent once", () => {
    const sendAt = "2026-10-21T22:12:00.000Z";
    using _fixture = renderChat([waiting(1, { text: "Check the deploy", sendAt })]);
    const detail = open("Check the deploy");
    expect(left(detail)).toBe("In 12:00");
    expect(detail.textContent).toContain(new Date(sendAt).toLocaleString());
    expect(detail.textContent).not.toContain("every");
    pass(61);
    expect(left(detail)).toBe("In 10:59");
    expect(row()).toContain("in 10:59");
    pass(11 * 60);
    expect(left(detail)).toBe("Sending…");
  });

  it("starts again for the next time while a repeating message is open", () => {
    const message = waiting(1, {
      text: "Look again",
      sendAt: "2026-10-21T22:00:30.000Z",
      repeatEverySeconds: 180,
    });
    using fixture = renderChat([message]);
    const detail = open("Look again");
    expect(left(detail)).toBe("In 0:30");
    expect(detail.textContent).toContain("every 3m until cancelled");
    pass(30);
    fixture.update({ ...message, pendingOccurrenceId: "turn" });
    expect(left(detail)).toBeUndefined();
    expect(detail.textContent).toContain("Awaiting Pi consumption");
    const next = "2026-10-21T22:03:32.000Z";
    pass(2);
    fixture.update({ ...message, sendAt: next });
    expect(left(detail)).toBe("In 3:00");
    expect(detail.textContent).toContain(new Date(next).toLocaleString());
    pass(1);
    expect(left(detail)).toBe("In 2:59");
  });

  const checking = (state: TriggerState, rest: Partial<ScheduledMessage> = {}) =>
    waiting(1, {
      text: "Look",
      trigger: {
        condition: { _tag: "Check", script: "date", directory: "/project", everySeconds: 300 },
        state,
        repeat: true,
      },
      ...rest,
    });

  it("counts down to the next run that Cake set for a check", () => {
    // Not the last run plus the interval.
    const check = {
      nextRunAt: "2026-10-21T22:01:00.000Z",
      lastRunAt: "2026-10-21T21:50:00.000Z",
    };
    using fixture = renderChat([checking({ check })]);
    const detail = open("Look");
    expect(
      within(detail).getByRole("heading", { name: "When a check finds something" }),
    ).toBeTruthy();
    expect(left(detail)).toBe("Next run in 1:00");
    expect(detail.textContent).toContain(new Date(check.nextRunAt).toLocaleString());
    expect(row()).toContain("next run in 1:00");
    pass(60);
    expect(left(detail)).toBe("Running now");
    expect(row()).toContain("running now");
    pass(120);
    expect(left(detail)).toBe(`Overdue since ${clock(check.nextRunAt)}`);
    fixture.update(
      checking({
        check: { nextRunAt: "2026-10-21T22:08:00.000Z", lastRunAt: "2026-10-21T22:03:00.000Z" },
      }),
    );
    expect(left(detail)).toBe("Next run in 5:00");
    // It found something, and runs again only after the message is delivered.
    fixture.update(checking({ check }, { sendAt: "2026-10-21T22:03:00.000Z" }));
    expect(left(detail)).toBeUndefined();
    expect(row()).not.toMatch(/next run|running now|overdue/);
  });

  it("says that a check is paused instead of a time", () => {
    using _fixture = renderChat([
      checking({
        check: { nextRunAt: "2026-10-21T22:01:00.000Z", lastRunAt: now, streak: 3 },
      }),
    ]);
    const detail = open("Look");
    expect(left(detail)).toBe("Paused until a run finds nothing");
    expect(detail.textContent).not.toContain("Next run");
    expect(row()).toContain("paused until a run finds nothing");
    expect(row()).not.toContain("next run");
  });

  it("has no time for a message that waits for an event", () => {
    using _fixture = renderChat([
      waiting(1, {
        text: "Go on",
        trigger: { condition: { _tag: "PlanLimitHit", plan: claude }, state: {} },
      }),
    ]);
    const detail = open("Go on");
    expect(
      within(detail).getByRole("heading", { name: "When Claude hits its limit" }),
    ).toBeTruthy();
    expect(left(detail)).toBeUndefined();
  });
});

describe("the dialog of /schedule", () => {
  const open = async (fixture: ReturnType<typeof renderChat>) => {
    await fixture.user.type(screen.getByRole("combobox"), "/schedule");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    return within(await screen.findByRole("dialog", { name: "Schedule a message" }));
  };
  const choose = (dialog: Awaited<ReturnType<typeof open>>, name: string, option: string) => {
    const select = dialog.getByRole<HTMLSelectElement>("combobox", { name });
    const value = [...select.options].find(({ text }) => text.trim() === option)?.value;
    fireEvent.change(select, { target: { value } });
  };

  it("continues on another model when a plan hits its limit", async () => {
    using fixture = renderChat();
    const dialog = await open(fixture);
    const submit = dialog.getByRole("button", { name: "Schedule" });
    expect(submit).toHaveProperty("disabled", true);
    await fixture.user.type(
      dialog.getByRole("textbox", { name: "Message" }),
      "Continue this work.",
    );
    choose(dialog, "When", "A plan hits its limit");
    expect(submit).toHaveProperty("disabled", true);
    await dialog.findByRole("option", { name: "ChatGPT" });
    choose(dialog, "Plan", "Claude");
    choose(dialog, "Model", "GPT");
    await fixture.user.click(submit);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fixture.schedule).toHaveBeenCalledExactlyOnceWith(
      {
        targetSessionId: chatId,
        createdBySessionId: chatId,
        text: "Continue this work.",
        model: model(presets[1]!),
        condition: { _tag: "PlanLimitHit", plan: claude },
      },
      expect.anything(),
    );
  });

  it("only changes the model when no message is written", async () => {
    using fixture = renderChat();
    const dialog = await open(fixture);
    choose(dialog, "When", "A plan’s limit resets");
    await dialog.findByRole("option", { name: "ChatGPT" });
    choose(dialog, "Plan", "Claude");
    choose(dialog, "Model", "Claude");
    choose(dialog, "Repeat", "Each time");
    await fixture.user.click(dialog.getByRole("button", { name: "Schedule" }));
    expect(fixture.schedule).toHaveBeenCalledExactlyOnceWith(
      {
        targetSessionId: chatId,
        createdBySessionId: chatId,
        model: model(presets[0]!),
        condition: { _tag: "PlanLimitReset", plan: claude },
        repeat: true,
      },
      expect.anything(),
    );
  });

  it("waits for a group of sessions, and runs a check in the project's folder", async () => {
    using fixture = renderChat();
    const dialog = await open(fixture);
    await fixture.user.type(dialog.getByRole("textbox", { name: "Message" }), "Go on");
    expect(
      dialog.getByRole("textbox", { name: "Message" }).closest('[data-slot="dictation-field"]'),
    ).not.toBeNull();
    choose(dialog, "When", "A group of sessions finishes");
    await fixture.user.type(dialog.getByRole("textbox", { name: "Group name" }), "Release");
    choose(dialog, "Add session", "Fix the parser");
    choose(dialog, "Add session", "Write the docs");
    await fixture.user.click(dialog.getByRole("button", { name: "Schedule" }));
    expect(fixture.schedule.mock.calls[0]?.[0].condition).toEqual({
      _tag: "GroupFinished",
      name: "Release",
      sessions: [
        { sessionId: "one", title: "Fix the parser" },
        { sessionId: "two", title: "Write the docs" },
      ],
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const again = await open(fixture);
    await fixture.user.type(again.getByRole("textbox", { name: "Message" }), "Look");
    choose(again, "When", "A script finds something");
    await fixture.user.type(again.getByRole("textbox", { name: "Script" }), "cat news");
    await fixture.user.click(again.getByRole("button", { name: "Schedule" }));
    expect(fixture.schedule.mock.calls[1]?.[0].condition).toEqual({
      _tag: "Check",
      script: "cat news",
      directory: "/project",
      everySeconds: 300,
    });
  });

  it("keeps the dialog open with the reason when Cake refuses", async () => {
    using fixture = renderChat();
    fixture.schedule.mockRejectedValueOnce(new Error("Cake can't see when Claude is out"));
    const dialog = await open(fixture);
    await fixture.user.type(dialog.getByRole("textbox", { name: "Message" }), "Go on");
    await fixture.user.click(dialog.getByRole("button", { name: "Schedule" }));
    expect((await dialog.findByRole("alert")).textContent).toContain("Cake can't see");
    expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe(
      "Go on",
    );
  });
});
