/** @vitest-environment jsdom */
import { StoreProvider } from "r-state-tree/react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "../../../src/renderer/client/Client";
import { fakeSavedDrafts } from "./fakes/saved-drafts";
import { ProjectComposerHeader } from "../../../src/renderer/components/project-composer-header";
import { ProjectPaneHeader } from "../../../src/renderer/components/project-pane-header";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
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
  const view = render(
    <StoreProvider store={root}>
      <ProjectPaneHeader session={session} browserMode={false} />
      <ProjectComposerHeader session={session} />
    </StoreProvider>,
  );
  return {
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
        evidence === "catalog" ? "Cloud workspace · Aquifer" : /^Cloud workspace · /,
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
      { ...local, configurationMode: "new-session" },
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
      "Cloud workspace · Aquifer",
    );
    expect(screen.queryByText("local-branch")).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("offers no checkout choices at session start, only Draft", () => {
    using _view = unmountOnDispose(render(pill({ configurationMode: "new-session" })));
    expect(screen.queryByRole("button", { name: "Current checkout" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New worktree" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose existing worktree" })).toBeNull();
    expect(screen.getByRole("button", { name: "Draft" })).toBeTruthy();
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
    const drafts = fakeSavedDrafts();
    await drafts.client.create({
      sessionId: "draft",
      projectPath: project.path,
      title: "Cloud work",
      text: "Work in the cloud",
      attachments: [],
      configuration,
    });
    const activate = vi.fn(drafts.client.activate);
    const create = vi.fn<Client["managedWorktrees"]["create"]>();
    const fixture = createRendererStoreFixture({
      projects: [project],
      client: {
        savedDrafts: { ...drafts.client, activate },
        managedWorktrees: { create },
        integrationPlugins: { list: async () => [pi, cloud] },
      },
    });
    await act(async () => fixture.root.modelCatalogStore.integrations.load());
    await fixture.root.sessionRegistry.pendingSessions.refreshSavedDrafts();
    return { fixture, create, activate };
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

  it("activates in the Project without preparing a stale new-worktree choice", async () => {
    const { fixture, create, activate } = await creationFixture();
    using _fixture = fixture;
    const creation = fixture.root.projectSessionCreationStore;
    expect(await creation.activateSavedDraft("draft", { kind: "new" })).toBe(true);
    expect(create).not.toHaveBeenCalled();
    expect(activate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "draft", workingDirectory: project.path }),
      expect.anything(),
    );
  });
});
