/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { ContextInspection } from "../../../src/contracts/conversations/context-inspection";
import type { JsonValue } from "../../../src/contracts/serialization/json-contract";
import { ContextInspector } from "../../../src/renderer/components/context-inspector";
import type { Client } from "../../../src/renderer/client/Client";
import { toJsonValue } from "../../../src/utils/to-json-value";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";

afterEach(cleanup);

function ordinarySessions(inspect: Client["sessionChats"]["inspect"]) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: ["one", "two"].map((sessionId) =>
      sessionSummary({ sessionId, projectPath: "/project" }),
    ),
    client: { sessionChats: { inspect } },
  });
  const conversation = (sessionId: string) =>
    fixture.root.sessionRegistry.load(sessionId, "/project").conversationSessionStore;
  return {
    conversation,
    store: conversation("one").contextInspectorStore,
    [Symbol.dispose]: () => fixture[Symbol.dispose](),
  };
}

it("distinguishes loading, failed reads and true emptiness, then refreshes real context", async () => {
  const pending = Promise.withResolvers<JsonValue>();
  const inspect = vi
    .fn<Client["sessionChats"]["inspect"]>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ sources: [] })
    .mockResolvedValue(toJsonValue(context));
  using fixture = ordinarySessions(inspect);
  const { store } = fixture;
  const user = userEvent.setup();
  const view = render(<ContextInspector store={store} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    expect(screen.getByRole("status", { name: "Loading context" })).toBeTruthy();
    expect(screen.queryByText(/tokens in current text/)).toBeNull();
    expect(screen.queryByText("No assembled context yet.")).toBeNull();
    await act(async () => pending.reject(new Error("Pi context read failed")));
    expect((await screen.findByRole("alert")).textContent).toContain("Pi context read failed");
    expect(screen.queryByText(/tokens in current text/)).toBeNull();
    expect(screen.queryByText("No assembled context yet.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("No assembled context yet.");
    expect(screen.getByText("≈0 tokens in current text")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Refresh context" }));
    await screen.findByRole("button", { name: "The current compressed summary" });
    expect(screen.getByText("≈27 tokens in current text")).toBeTruthy();
  } finally {
    view.unmount();
  }
});

it("routes selection changes to the new conversation and ignores the previous late response", async () => {
  const pending = Promise.withResolvers<JsonValue>();
  const next = { sources: [{ id: "next", title: "The next session", text: "Its context" }] };
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>(async ({ sessionId }) =>
    sessionId === "two" ? next : pending.promise,
  );
  using fixture = ordinarySessions(inspect);
  const second = fixture.conversation("two").contextInspectorStore;
  const user = userEvent.setup();
  const view = render(<ContextInspector store={fixture.store} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    view.rerender(<ContextInspector store={second} />);
    expect(inspect.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await screen.findByRole("button", { name: "The next session" });
    await act(async () => pending.resolve({ sources: [] }));
    expect(screen.getByRole("button", { name: "The next session" })).toBeTruthy();
    expect(screen.queryByText("No assembled context yet.")).toBeNull();
  } finally {
    view.unmount();
  }
});

const context: ContextInspection = {
  sources: [
    { id: "system", title: "System prompt", text: "Literal **instructions** and <tags>." },
    {
      id: "instructions",
      title: "AGENTS.md",
      source: "/project/AGENTS.md",
      text: "Included file contents",
    },
    { id: "tools", title: "Tools", text: "Tool declarations" },
    {
      id: "memory",
      title: "Memory",
      children: [
        {
          id: "memory-0",
          title: "The current compressed summary",
          kind: "summary",
          detail: { entryId: "summary" },
        },
      ],
    },
  ],
};
const older: ContextInspection = {
  sources: [
    {
      id: "earlier-a",
      title: "Earlier summary A",
      kind: "summary",
      detail: { entryId: "branch-a" },
    },
    {
      id: "earlier-b",
      title: "Earlier summary B",
      kind: "summary",
      detail: { entryId: "branch-b" },
    },
  ],
};
const baseline: ContextInspection = {
  sources: [
    {
      id: "leaf-a",
      title: "Summary of one original",
      kind: "summary",
      detail: { entryId: "leaf-a" },
    },
    {
      id: "leaf-b",
      title: "Another original summary",
      kind: "summary",
      detail: { entryId: "leaf-b" },
    },
  ],
};
const originals: ContextInspection = {
  sources: [
    { id: "original-1", title: "You", text: "Keep it quiet and simple.", kind: "original" },
    {
      id: "original-2",
      title: "Assistant",
      text: "I will use disclosure triangles.",
      kind: "original",
    },
  ],
};

it("browses sources and nested source detail as literal, read-only detail", async () => {
  const currentDetail = { entryId: "summary" };
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>(async (input) => {
    if (input.kind === "context-outline") return toJsonValue(context);
    if (input.kind === "memory-detail")
      return toJsonValue(
        input.entryId === "summary" ? older : input.entryId === "branch-a" ? baseline : originals,
      );
    throw new Error("The context reader must not run agent commands");
  });
  using fixture = ordinarySessions(inspect);
  const { store } = fixture;
  const sessionId = "one";
  const user = userEvent.setup();
  const view = render(<ContextInspector store={store} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await screen.findByRole("button", { name: "The current compressed summary" });
    expect(screen.getByText("≈27 tokens in current text").getAttribute("data-tooltip")).toContain(
      "Includes active summaries; excludes earlier detail",
    );
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(inspect.mock.calls[0]?.[0]).toEqual({ sessionId, kind: "context-outline" });
    await user.click(screen.getByRole("button", { name: "System prompt" }));
    expect(screen.getByText("Literal **instructions** and <tags>.").textContent).toBe(
      "Literal **instructions** and <tags>.",
    );
    expect(document.querySelector("strong")).toBeNull();
    await user.click(screen.getByRole("button", { name: "AGENTS.md" }));
    expect(screen.getByText("Included file contents")).toBeTruthy();
    expect(inspect).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "The current compressed summary" }));
    await screen.findByRole("button", { name: "Earlier summary A" });
    await user.click(screen.getByRole("button", { name: "Earlier summary A" }));
    await screen.findByRole("button", { name: "Summary of one original" });
    await user.click(screen.getByRole("button", { name: "Summary of one original" }));
    await screen.findByText("Keep it quiet and simple.");
    expect(screen.getAllByText("Original")).toHaveLength(2);
    expect(screen.getByText("I will use disclosure triangles.")).toBeTruthy();
    expect(inspect.mock.calls.map(([input]) => input.kind)).toEqual([
      "context-outline",
      "memory-detail",
      "memory-detail",
      "memory-detail",
    ]);
    expect(inspect.mock.calls[1]?.[0]).toEqual({
      sessionId,
      kind: "memory-detail",
      ...currentDetail,
    });
    const earlierDetail = { entryId: "branch-a" };
    expect(inspect.mock.calls[2]?.[0]).toEqual({
      sessionId,
      kind: "memory-detail",
      ...earlierDetail,
    });
    await user.click(screen.getByRole("button", { name: "The current compressed summary" }));
    await user.click(screen.getByRole("button", { name: "The current compressed summary" }));
    expect(inspect.mock.calls[3]?.[0]).toEqual({
      sessionId,
      kind: "memory-detail",
      entryId: "leaf-a",
    });
    expect(inspect).toHaveBeenCalledTimes(4);
    expect(screen.getByText("≈27 tokens in current text")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close context" }));
    expect(screen.queryByText(/tokens in current text/)).toBeNull();
    expect(store.sources).toEqual([]);
    expect(store.details).toEqual({});
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Browse context" }));
  } finally {
    view.unmount();
  }
});

it("offers retry for failed history without losing the current summary", async () => {
  let failed = false;
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>(async (input) => {
    if (input.kind === "context-outline") return toJsonValue(context);
    if (!failed) {
      failed = true;
      throw new Error("Earlier detail unavailable");
    }
    return toJsonValue(originals);
  });
  using fixture = ordinarySessions(inspect);
  const { store } = fixture;
  const user = userEvent.setup();
  const view = render(<ContextInspector store={store} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await user.click(await screen.findByRole("button", { name: "The current compressed summary" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Earlier detail unavailable");
    expect(
      screen
        .getByRole("button", { name: "The current compressed summary" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Keep it quiet and simple.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("≈27 tokens in current text")).toBeTruthy();
  } finally {
    view.unmount();
  }
});

it("aborts a closed reader, ignores its late result, and refreshes from the current scope on reopen", async () => {
  let release: (value: JsonValue) => void = () => {
    throw new Error("No pending read");
  };
  const inspect = vi
    .fn<Client["sessionChats"]["inspect"]>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValue(toJsonValue(context));
  using fixture = ordinarySessions(inspect);
  const { store } = fixture;
  const user = userEvent.setup();
  const view = render(<ContextInspector store={store} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Context" }), { key: "Escape" });
    expect(inspect.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await act(async () => {
      release(toJsonValue(context));
    });
    expect(store.sources).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await screen.findByRole("button", { name: "System prompt" });
    await user.click(screen.getByRole("button", { name: "Refresh context" }));
    await waitFor(() => expect(inspect).toHaveBeenCalledTimes(3));
    await screen.findByRole("button", { name: "System prompt" });
  } finally {
    view.unmount();
  }
});
