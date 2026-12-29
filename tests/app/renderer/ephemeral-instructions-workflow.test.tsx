/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { EphemeralInstruction } from "../../../src/contracts/cake-chats/ephemeral-instructions";
import { cakeChatBuiltinSlashCommands } from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { CakeChatSurface } from "../../../src/renderer/components/cake-chat-surface";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const now = Date.parse("2026-10-21T22:00:00.000Z");
const item = (
  index: number,
  rest: Partial<EphemeralInstruction> & Pick<EphemeralInstruction, "kind" | "text">,
): EphemeralInstruction => ({
  id: `00000000-0000-4000-8000-00000000000${index}`,
  addedBy: "user",
  addedAt: now,
  ...rest,
});
const plain = item(1, { kind: "skill", name: "plain", text: "Use plain words.\nBe brief." });
const release = item(2, { kind: "skill", name: "release", text: "Release.", addedBy: "agent" });
const short = item(3, { kind: "instruction", text: "Answer in one sentence.\nAlways." });

/** The renderer over real Stores, with what the backend keeps for one chat. */
function renderChat(sessionId: string, items: readonly EphemeralInstruction[], fail = false) {
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>();
  const change = vi.fn<Client["cakeChats"]["changeEphemeralInstructions"]>(
    async ({ change: wanted }) => {
      if (fail) throw new Error("The chat's memory is busy");
      const current = chat.model.ephemeralInstructions;
      act(() => {
        chat.model.ephemeralInstructions =
          wanted._tag === "Add"
            ? [...current, item(4, { kind: "instruction", text: wanted.text })]
            : wanted._tag === "Close"
              ? current.filter(({ id }) => id !== wanted.id)
              : current.map(({ untilCompaction, ...each }) => {
                  const chosen = each.id === wanted.id ? wanted.untilCompaction : untilCompaction;
                  return { ...each, ...(chosen ? { untilCompaction: true as const } : null) };
                });
      });
    },
  );
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    client: {
      artifacts: { effective: async () => [] },
      sessionChats: { prompt },
      cakeChats: { changeEphemeralInstructions: change },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId, title: "Chat", projectPath: "/project" }],
  });
  const collection = fixture.root.cakeChatCollectionStore;
  const chat = collection.registry.load(sessionId);
  collection.sessionLayoutStore.showSession(sessionId);
  fixture.root.navigationStore.selectCakeChat(sessionId);
  applyConversationUpdate(chat.model, {
    _tag: "Snapshot",
    revision: 1,
    snapshot: {
      sessionId,
      sessionFile: "/chat.sqlite",
      parts: [],
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      diagnostics: [],
      commands: cakeChatBuiltinSlashCommands,
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    },
  });
  chat.model.ephemeralInstructions = items;
  const view = render(
    <StoreProvider store={fixture.root}>
      <CakeChatSurface />
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    change,
    prompt,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

const list = () => screen.getByRole("list", { name: "Active skills and instructions" });
const option = expect.objectContaining({ signal: expect.any(AbortSignal) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe.each([
  ["Cake Chat", CAKE_CHAT_SESSION_ID],
  ["Project Chat", `project-chat:${"a".repeat(64)}`],
])("skills and temporary instructions in %s", (_name, sessionId) => {
  it("counts them in one pill and lists each with its text and who added it", async () => {
    using fixture = renderChat(sessionId, [plain, release, short]);
    await fixture.user.click(
      await screen.findByRole("button", { name: "2 skills, 1 instruction active" }),
    );
    const rows = within(list()).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent?.trim())).toEqual([
      "plainAdded by you",
      "releaseAdded by agent",
      "Answer in one sentence.Added by you",
    ]);
    await fixture.user.click(within(rows[0]!).getByRole("button", { name: /^plain/ }));
    expect(rows[0]!.textContent).toContain(plain.text);
  });

  it("closes several and removes the pill with the last one", async () => {
    using fixture = renderChat(sessionId, [plain, release]);
    await fixture.user.click(await screen.findByRole("button", { name: "2 skills active" }));
    await fixture.user.click(screen.getByRole("button", { name: "Remove now: plain" }));
    await fixture.user.click(await screen.findByRole("button", { name: "Remove now: release" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /active$/ })).toBeNull());
    expect(fixture.change.mock.calls).toEqual(
      [plain, release].map(({ id }) => [{ sessionId, change: { _tag: "Close", id } }, option]),
    );
    expect(fixture.prompt).not.toHaveBeenCalled();
  });

  it("keeps one only until the next compaction, and undoes that", async () => {
    using fixture = renderChat(sessionId, [plain, release]);
    await fixture.user.click(await screen.findByRole("button", { name: "2 skills active" }));
    const control = () => screen.getByRole("button", { name: "Keep until next compaction: plain" });
    const texts = () =>
      within(list())
        .getAllByRole("listitem")
        .map((row) => row.textContent?.trim());
    expect(control().getAttribute("aria-pressed")).toBe("false");
    await fixture.user.click(control());
    await waitFor(() => expect(control().getAttribute("aria-pressed")).toBe("true"));
    expect(texts()).toEqual(["plainAdded by you Until next compaction", "releaseAdded by agent"]);
    await fixture.user.click(control());
    await waitFor(() => expect(control().getAttribute("aria-pressed")).toBe("false"));
    expect(texts()).toEqual(["plainAdded by you", "releaseAdded by agent"]);
    expect(fixture.change.mock.calls).toEqual(
      [true, false].map((untilCompaction) => [
        { sessionId, change: { _tag: "SetUntilCompaction", id: plain.id, untilCompaction } },
        option,
      ]),
    );
  });

  it("adds an instruction with /instruct and sends no message", async () => {
    using fixture = renderChat(sessionId, []);
    const input = screen.getByRole<HTMLTextAreaElement>("combobox");
    await fixture.user.type(input, "/instruct Answer in one sentence.");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    expect(fixture.change).toHaveBeenCalledExactlyOnceWith(
      { sessionId, change: { _tag: "Add", text: "Answer in one sentence." } },
      option,
    );
    expect(await screen.findByRole("button", { name: "1 instruction active" })).toBeDefined();
    expect(input.value).toBe("");
    expect(fixture.prompt).not.toHaveBeenCalled();
  });

  it("keeps the draft when an instruction has no text or could not be added", async () => {
    using fixture = renderChat(sessionId, [], true);
    const input = screen.getByRole<HTMLTextAreaElement>("combobox");
    await fixture.user.type(input, "/instruct");
    await fixture.user.keyboard("{Escape}");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Usage: /instruct <instruction>")).toBeDefined();
    await fixture.user.type(input, " Be brief");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("The chat's memory is busy")).toBeDefined();
    expect(input.value).toBe("/instruct Be brief");
    expect(fixture.prompt).not.toHaveBeenCalled();
  });
});
