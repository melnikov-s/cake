/** @vitest-environment jsdom */
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectComposerHeader } from "../../../src/renderer/components/project-composer-header";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectSnapshot } from "../../../src/services/integrations/projection";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const project = projectRecord({ path: "/project" });
const cloud = {
  id: "aquifer",
  name: "Aquifer",
  builtin: false,
  capabilities: { tools: true, remoteWorkspace: true },
};
const local = { id: "scripted", name: "Scripted", builtin: false, capabilities: { tools: true } };
const aquifer = [
  { key: "aquifer.env", text: "production" },
  { key: "aquifer.profile", text: "riverbed" },
  { key: "aquifer.status", text: "idle" },
];

// jsdom has no layout: text is 8px per character, and the strip is as wide as the test says.
let stripWidth = 0;
let resizeCallbacks: Array<() => void> = [];
beforeEach(() => {
  stripWidth = 0;
  resizeCallbacks = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const width =
        this.dataset.slot === "status-strip"
          ? stripWidth
          : this.parentElement?.dataset.slot === "status-strip-measure"
            ? (this.textContent?.length ?? 0) * 8
            : 0;
      return new DOMRect(0, 0, width, 0);
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function resizeStrip(width: number) {
  act(() => {
    stripWidth = width;
    for (const callback of resizeCallbacks) callback();
  });
}

async function renderSession(
  options: {
    integration?: typeof cloud | typeof local;
    statuses?: readonly { key: string; text: string }[];
    worktree?: boolean;
    resolved?: boolean;
  } = {},
) {
  const { integration, statuses = [], worktree = false, resolved = false } = options;
  const workingDirectory = worktree ? "/worktree" : project.path;
  const fixture = createRendererStoreFixture({
    projects: [project],
    sessions: [
      {
        ...sessionSummary({
          sessionId: "bound",
          projectPath: project.path,
          workingDirectory,
          resolved,
        }),
        ...(integration ? { integration: integration.id } : null),
      },
    ],
    client: {
      integrationPlugins: {
        list: async () => [
          { id: "pi", name: "Pi", builtin: true },
          ...(integration ? [integration] : []),
        ],
      },
      managedWorktrees: { landing: async () => ({ status: undefined }) },
    },
  });
  if (worktree)
    applySnapshot(fixture.models.worktrees, {
      worktrees: [
        {
          projectPath: project.path,
          worktreePath: workingDirectory,
          branch: "agent/local-branch",
          baseBranch: "main",
          state: "active",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
  await act(async () => fixture.root.modelCatalogStore.integrations.load());
  const session = fixture.root.sessionRegistry.load("bound", workingDirectory);
  const conversation = fixture.models.projectConversation("bound", workingDirectory);
  applyConversationUpdate(conversation, {
    _tag: "Snapshot",
    revision: 1,
    snapshot: projectSnapshot(
      { sessionId: "bound", integrationId: integration?.id ?? "pi", nativeRef: "native" },
      { messages: [], streaming: false, extensionUi: { statuses } },
      integration?.capabilities ?? {},
      workingDirectory,
    ),
  });
  let revision = 1;
  const view = render(
    <StoreProvider store={fixture.root}>
      <ProjectComposerHeader session={session} />
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    /** Omitting the text clears the status, as an integration or Pi extension does. */
    setStatus(key: string, text?: string) {
      act(() =>
        applyConversationUpdate(conversation, {
          _tag: "Event",
          revision: ++revision,
          event: {
            _tag: "ExtensionUi",
            sessionId: "bound",
            event: { kind: "status", key, ...(text === undefined ? null : { text }) },
          },
        }),
      );
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

const strip = () => screen.getByRole("status", { name: "Session status" });
/** What a sighted user reads on the line, including the hidden count. */
const line = () =>
  Array.from(
    strip().querySelectorAll('[aria-hidden="true"] > *'),
    (element) => element.textContent,
  );

describe("Session statuses in the cloud workspace bar", () => {
  it("shares the bar with the badge and drops prefixes that repeat the integration", async () => {
    using _session = await renderSession({ integration: cloud, statuses: aquifer });
    const bar = screen.getByTestId("cloud-workspace");
    expect(within(bar).getByTestId("cloud-workspace-badge").textContent).toBe(
      "Cloud workspace · Aquifer",
    );
    expect(bar.contains(strip())).toBe(true);
    expect(line()).toEqual(["env production", "profile riverbed", "status idle"]);
    expect(screen.getAllByRole("status")).toEqual([strip()]);
  });

  it("updates in place, adds and clears statuses live", async () => {
    using session = await renderSession({ integration: cloud, statuses: aquifer });
    session.setStatus("aquifer.profile", "delta");
    expect(line()).toEqual(["env production", "profile delta", "status idle"]);
    session.setStatus("aquifer.sse", "reconnecting (1)");
    expect(line()).toEqual([
      "env production",
      "profile delta",
      "status idle",
      "sse reconnecting (1)",
    ]);
    session.setStatus("aquifer.sse");
    session.setStatus("aquifer.env");
    expect(line()).toEqual(["profile delta", "status idle"]);
    session.setStatus("aquifer.profile");
    session.setStatus("aquifer.status");
    expect(screen.queryByRole("status", { name: "Session status" })).toBeNull();
    expect(screen.getByTestId("cloud-workspace-badge")).toBeTruthy();
  });

  it("collapses what does not fit into a count as the pane and the statuses change", async () => {
    using session = await renderSession({ integration: cloud, statuses: aquifer });
    // 14, 16 and 11 characters at 8px, and a 16px count.
    resizeStrip(328);
    expect(line()).toEqual(["env production", "profile riverbed", "status idle"]);
    resizeStrip(327);
    expect(line()).toEqual(["env production", "profile riverbed", "+1"]);
    resizeStrip(130);
    expect(line()).toEqual(["env production", "+2"]);
    resizeStrip(32);
    expect(line()).toEqual(["+3"]);
    resizeStrip(327);
    session.setStatus("aquifer.profile", "rb");
    expect(line()).toEqual(["env production", "profile rb", "status idle"]);
  });

  it("shows every original key and value on keyboard focus, live, until Escape", async () => {
    const reason = "reconnecting because the workspace closed the stream ".repeat(4).trim();
    using session = await renderSession({
      integration: cloud,
      statuses: [...aquifer, { key: "aquifer.acp", text: reason }],
    });
    resizeStrip(32);
    expect(line()).toEqual(["+4"]);
    await session.user.tab();
    expect(document.activeElement).toBe(strip());
    const tooltip = await screen.findByRole("tooltip");
    for (const { key, text } of [...aquifer, { key: "aquifer.acp", text: reason }]) {
      expect(within(tooltip).getByText(key)).toBeTruthy();
      expect(within(tooltip).getByText(text)).toBeTruthy();
    }
    session.setStatus("aquifer.status", "running");
    expect(within(tooltip).getByText("running")).toBeTruthy();
    expect(within(tooltip).queryByText("idle")).toBeNull();
    await session.user.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("opens the same tooltip on hover and closes it when the statuses clear", async () => {
    using session = await renderSession({
      integration: cloud,
      statuses: [{ key: "aquifer.env", text: "production" }],
    });
    await session.user.hover(strip());
    expect((await screen.findByRole("tooltip")).textContent).toContain("aquifer.env");
    session.setStatus("aquifer.env");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

describe("Session statuses without a cloud workspace", () => {
  it("get their own bar only while there is something to say", async () => {
    using session = await renderSession({ integration: local });
    expect(screen.queryByRole("status", { name: "Session status" })).toBeNull();
    session.setStatus("scripted.index", "Indexing");
    expect(line()).toEqual(["index Indexing"]);
    expect(screen.queryByTestId("cloud-workspace")).toBeNull();
    // A key that is only the integration's name adds nothing to its text.
    session.setStatus("scripted", "Compacting");
    expect(line()).toEqual(["index Indexing", "Compacting"]);
    session.setStatus("scripted.index");
    session.setStatus("scripted");
    expect(screen.queryByRole("status", { name: "Session status" })).toBeNull();
  });

  it("join the worktree bar beside its branch", async () => {
    using _session = await renderSession({
      integration: local,
      worktree: true,
      statuses: [{ key: "scripted.env", text: "staging" }],
    });
    const toolbar = screen.getByTestId("worktree-pill-toolbar");
    expect(within(toolbar).getByTestId("worktree-branch").textContent).toBe("local-branch");
    expect(toolbar.contains(strip())).toBe(true);
    expect(line()).toEqual(["env staging"]);
  });

  it("stay visible in a resolved session's notice", async () => {
    using _session = await renderSession({
      integration: cloud,
      resolved: true,
      statuses: aquifer,
    });
    expect(screen.getByTestId("resolved-session-notice").contains(strip())).toBe(true);
  });

  it("keep a Pi extension's full key", async () => {
    using session = await renderSession();
    session.setStatus("pi-lens", "ready");
    expect(line()).toEqual(["pi-lens ready"]);
  });
});
