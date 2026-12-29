/** @vitest-environment jsdom */
import { StoreProvider } from "r-state-tree/react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { ProjectComposerHeader } from "../../../src/renderer/components/project-composer-header";
import { ProjectPaneHeader } from "../../../src/renderer/components/project-pane-header";
import { WorkspaceModeControls } from "../../../src/renderer/components/workspace-mode-controls";
import { MarkdownLinkProvider } from "../../../src/renderer/components/ai-elements/markdown";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { applySessionSignalsUpdate } from "../../../src/renderer/reducers/SessionSignalsReducer";
import { projectSnapshot } from "../../../src/services/integrations/projection";
import {
  WorktreePill,
  type WorktreePillProps,
} from "../../../src/renderer/components/worktree-pill";
import type { WorktreeCreationStore } from "../../../src/renderer/stores/WorktreeCreationStore";
import type { WorktreeStore } from "../../../src/renderer/stores/WorktreeStore";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";

afterEach(cleanup);

const pi = { id: "pi", name: "Pi", builtin: true };
const cloud = {
  id: "aquifer",
  name: "Aquifer",
  builtin: false,
  capabilities: { tools: true, remoteWorkspace: true },
};
const local = { id: "scripted", name: "Scripted", builtin: false, capabilities: { tools: true } };
const project = projectRecord({ path: "/project" });

const sessionPage =
  "https://agents.example.com/sessions/sess_1?team=a.example.com&q=a%20b+c&empty=";

type Evidence = "summary" | "catalog" | "snapshot";

async function renderSession(integration: typeof cloud | typeof local, evidence: Evidence) {
  const bound = {
    ...sessionSummary({ sessionId: "bound", projectPath: project.path }),
    integration: integration.id,
    ...(evidence === "summary" ? { remoteWorkspace: true } : null),
  };
  const fixture = createRendererStoreFixture({
    projects: [project],
    sessions: [bound],
    client: { integrationPlugins: { list: async () => [pi, integration] } },
  });
  const { root } = fixture;
  if (evidence === "catalog") await act(async () => root.modelCatalogStore.integrations.load());
  const session = root.sessionRegistry.load("bound", project.path);
  if (evidence === "snapshot")
    applyConversationUpdate(fixture.models.projectConversation("bound", project.path), {
      _tag: "Snapshot",
      revision: 1,
      snapshot: projectSnapshot(
        { sessionId: "bound", integrationId: integration.id, nativeRef: "native" },
        { messages: [], streaming: false },
        integration.capabilities,
        project.path,
      ),
    });
  root.navigationStore.selectProjectSession("bound");
  root.projectWorkbenchStore.showLoadedSession("bound");
  const view = render(
    <StoreProvider store={root}>
      <WorkspaceModeControls mode="normal" />
      <ProjectPaneHeader session={session} />
      <ProjectComposerHeader session={session} />
    </StoreProvider>,
  );
  return {
    /** The always-on session feed. The Sessions list may never have been opened. */
    signal: (webUrl?: string) =>
      act(async () =>
        applySessionSignalsUpdate(fixture.models.sessionCatalog, {
          _tag: "Upserted",
          session: {
            sessionId: "bound",
            integration: integration.id,
            projectPath: project.path,
            workingDirectory: project.path,
            running: false,
            unread: false,
            ...(webUrl ? { webUrl } : null),
          },
        }),
      ),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

const localControls = () => ({
  vscode: screen.queryByRole("button", { name: "VS Code" }),
  terminal: screen.queryByRole("button", { name: "Terminal" }),
  changes: screen.queryByRole("button", { name: /^Review changes/ }),
});

describe("Remote workspace chrome", () => {
  it.each(["summary", "catalog", "snapshot"] as const)(
    "replaces local git, changes, Terminal and VS Code using %s evidence",
    async (evidence) => {
      using _session = await renderSession(cloud, evidence);
      expect(screen.getByTestId("cloud-workspace-badge").textContent).toMatch(
        evidence === "catalog" ? "Cloud workspace: Aquifer" : /^Cloud workspace: /,
      );
      expect(screen.queryByTestId("worktree-pill")).toBeNull();
      expect(localControls()).toEqual({ vscode: null, terminal: null, changes: null });
      expect(screen.getByRole("button", { name: "Browser" })).toBeTruthy();
    },
  );

  it("keeps local controls for a local custom integration", async () => {
    using _session = await renderSession(local, "snapshot");
    expect(screen.queryByTestId("cloud-workspace-badge")).toBeNull();
    const controls = localControls();
    expect(controls.vscode).toBeTruthy();
    expect(controls.terminal).toBeTruthy();
    expect(controls.changes).toBeTruthy();
  });

  it("turns the marker into a link when its page becomes known, and back when it is removed", async () => {
    using session = await renderSession(cloud, "summary");
    const marker = () => screen.getByTestId("cloud-workspace-badge");
    await waitFor(() => expect(marker().textContent).toBe("Cloud workspace: Aquifer"));
    expect(marker().tagName).toBe("SPAN");
    await session.signal(sessionPage);
    expect(marker()).toBe(screen.getByRole("link", { name: /^Open Cloud workspace: / }));
    expect(marker().getAttribute("href")).toBe(sessionPage);
    expect(marker().textContent).toBe("Cloud workspace: Aquifer");
    await session.signal();
    expect(marker().tagName).toBe("SPAN");
    expect(screen.queryByRole("button", { name: "Copy session link" })).toBeNull();
  });
});

describe("WorktreePill", () => {
  const creation = {
    choice: () => ({ kind: "current" }),
    candidates: () => [],
    isPreparing: () => false,
    select: () => undefined,
  } as unknown as WorktreeCreationStore;
  const aquifer = { name: "Aquifer", icon: "lake" } as const;
  const actions = { status: undefined, isBusy: false, stalled: false } as unknown as WorktreeStore;
  const record = {
    projectPath: "/project",
    worktreePath: "/project-tree",
    branch: "agent/local-branch",
    baseBranch: "main",
    state: "active" as const,
    createdAt: "2026-01-01",
  };
  const pill = (props: Partial<WorktreePillProps>) => (
    <WorktreePill
      creation={creation}
      actions={actions}
      record={record}
      sessionId="bound"
      projectPath="/project"
      onConfigured={() => undefined}
      header={<span data-testid="activity-strip">Activity</span>}
      cloudWorkspace="Aquifer"
      {...props}
    />
  );

  it("shows once what the session runs on, whatever else the bar offers", () => {
    const local = { cloudWorkspace: undefined };
    for (const props of [
      {},
      local,
      { ...local, record: undefined },
      { ...local, configuring: true },
      { ...local, resolved: true },
    ] as const) {
      using view = unmountOnDispose(render(pill({ ...props, integration: aquifer })));
      const icons = () => view.container.querySelectorAll('[data-slot="integration-icon"]');
      expect([...icons()].map((icon) => icon.getAttribute("title"))).toEqual(["Aquifer"]);
      view.rerender(pill(props));
      expect(icons()).toHaveLength(0);
    }
  });

  it("keeps the activity strip and shows only a read-only badge", () => {
    using _view = unmountOnDispose(render(pill({})));
    expect(screen.getByTestId("activity-strip")).toBeTruthy();
    expect(screen.getByTestId("cloud-workspace-badge").textContent).toBe(
      "Cloud workspace: Aquifer",
    );
    expect(screen.queryByText("local-branch")).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("opens and copies the session's page exactly, by mouse and by keyboard", async () => {
    const openExternalUrl = vi.fn();
    using _view = unmountOnDispose(
      render(
        <MarkdownLinkProvider actions={{ openExternalUrl, openSession: vi.fn() }}>
          {pill({ cloudWorkspaceUrl: sessionPage })}
        </MarkdownLinkProvider>,
      ),
    );
    const user = userEvent.setup();
    const copied = vi.spyOn(navigator.clipboard, "writeText");
    const link = screen.getByRole("link", { name: "Open Cloud workspace: Aquifer in browser" });
    expect(link.textContent).toBe("Cloud workspace: Aquifer");
    await user.click(link);
    expect(openExternalUrl.mock.calls).toEqual([[sessionPage]]);
    link.blur();
    await user.tab();
    expect(document.activeElement).toBe(link);
    await user.keyboard("{Enter}");
    expect(openExternalUrl.mock.calls).toEqual([[sessionPage], [sessionPage]]);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Copy session link" }));
    await user.keyboard("{Enter}");
    expect(copied.mock.calls).toEqual([[sessionPage]]);
    expect(screen.getByRole("button", { name: "Copied session link" })).toBeTruthy();
  });

  it("offers no checkout choices at session start", () => {
    using _view = unmountOnDispose(render(pill({ configuring: true })));
    expect(screen.queryByRole("button", { name: "Current checkout" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New worktree" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose existing worktree" })).toBeNull();
  });

  it("keeps the Resolved session banner and activity strip", () => {
    using _view = unmountOnDispose(render(pill({ resolved: true })));
    expect(screen.getByTestId("activity-strip")).toBeTruthy();
    expect(screen.getByTestId("resolved-session-notice").textContent).toContain("Resolved session");
  });
});

describe("Renderer session creation for a cloud workspace", () => {
  const configuration = {
    integration: cloud.id,
    provider: "aquifer",
    modelId: "agent",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  async function creationFixture() {
    const start = vi.fn<Client["projectSessions"]["start"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000001"),
    );
    const create = vi.fn<Client["managedWorktrees"]["create"]>();
    const fixture = createRendererStoreFixture({
      projects: [project],
      client: {
        projectSessions: { start },
        workspaces: { generateSessionTitle: async () => undefined },
        managedWorktrees: { create },
        integrationPlugins: { list: async () => [pi, cloud] },
      },
    });
    await act(async () => fixture.root.modelCatalogStore.integrations.load());
    return { fixture, create, start };
  }

  it("rejects a requested worktree before creating any local checkout", async () => {
    const { fixture, create } = await creationFixture();
    using _fixture = fixture;
    await expect(
      fixture.root.projectSessionCreationStore.createPromptedSession({
        workspacePath: project.path,
        name: "Cloud work",
        initialPrompt: "Work in the cloud",
        model: configuration,
        worktreeName: "cloud-work",
      }),
    ).rejects.toThrow(/cloud workspace; omit worktreeName/);
    expect(create).not.toHaveBeenCalled();
  });

  it("starts in the Project without preparing a stale new-worktree choice", async () => {
    const { fixture, create, start } = await creationFixture();
    using _fixture = fixture;
    const creation = fixture.root.projectSessionCreationStore;
    const { pendingSessions } = fixture.root.sessionRegistry;
    pendingSessions.prepareStaged(project.path, "unsent");
    creation.worktrees.select("unsent", { kind: "new" });
    pendingSessions.conversation("unsent")!.setConfiguration(configuration);
    expect(
      await creation.start("unsent", {
        sessionId: "unsent",
        delivery: "prompt",
        text: "Work in the cloud",
        attachments: [],
        renderUserMessageAsMarkdown: false,
      }),
    ).toBe(true);
    expect(create).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "unsent", workingDirectory: project.path }),
      expect.anything(),
    );
  });
});
