/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConversationBreadcrumb } from "../../../src/renderer/components/conversation-breadcrumb";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderIdentity(sessionId = "task", staged = false) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: staged
      ? []
      : [sessionSummary({ sessionId: "task", projectPath: "/project", title: "Build identity" })],
  });
  if (staged) fixture.root.sessionRegistry.pendingSessions.prepareStaged("/project", sessionId);
  fixture.root.navigationStore.selectProjectSession(sessionId);
  const view = render(
    <StoreProvider store={fixture.root}>
      <ConversationBreadcrumb sessionId={sessionId} />
    </StoreProvider>,
  );
  return {
    ...fixture,
    user: userEvent.setup(),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

it("keeps staged ownership and reactive manual names without listing an unsent session", async () => {
  using f = renderIdentity("unsent", true);
  const pending = f.root.sessionRegistry.pendingSessions;
  const header = screen.getByRole("navigation", { name: "Conversation identity" });
  const assertIdentity = (title: string) => {
    expect(header.textContent).toBe(`Project›${title}`);
    expect(within(header).queryByRole("button", { name: "Cake Chat" })).toBeNull();
    expect(within(header).getByRole("button", { name: title }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(f.root.conversationNavigatorStore.lineageFor("unsent").at(-1)?.title).toBe(title);
  };
  assertIdentity("New chat");
  act(() => pending.conversation("unsent")!.setName("Manually named"));
  assertIdentity("Manually named");
  expect(pending.summaries).toEqual([]);
  expect(f.root.sessionCatalogStore.find("unsent")).toBeUndefined();
  expect(f.root.conversationNavigatorStore.tree("/project").byKey.has("session:unsent")).toBe(
    false,
  );

  // Both rejected starts and canceled preparation return through this same boundary.
  act(() => pending.projectSubmission("unsent", "First prompt"));
  assertIdentity("Manually named");
  act(() => pending.cancelSubmission("unsent"));
  assertIdentity("Manually named");
  expect(pending.summaries).toEqual([]);
  expect(f.root.sessionCatalogStore.find("unsent")).toBeUndefined();
  const openProjectChat = vi
    .spyOn(f.root.navigationStore, "openProjectChat")
    .mockResolvedValue(true);
  await f.user.click(within(header).getByRole("button", { name: "Project" }));
  expect(openProjectChat).toHaveBeenCalledWith("/project");
});

it("keeps generated first-send identity through cancellation, acceptance and durable catalog replacement", () => {
  using f = renderIdentity("unsent", true);
  const pending = f.root.sessionRegistry.pendingSessions;
  const header = screen.getByRole("navigation", { name: "Conversation identity" });
  const assertTitle = (title: string) => {
    expect(header.textContent).toBe(`Project›${title}`);
  };
  act(() => pending.projectSubmission("unsent", "First prompt"));
  assertTitle("First prompt");
  act(() => pending.conversation("unsent")!.setFallbackTitle("Generated title"));
  assertTitle("Generated title");
  act(() => pending.cancelSubmission("unsent"));
  assertTitle("Generated title");
  act(() => {
    pending.projectSubmission("unsent", "Retry prompt");
    pending.conversation("unsent")!.setFallbackTitle("Generated retry");
    pending.materialize("unsent", "/project");
  });
  assertTitle("Generated retry");
  act(() =>
    applySnapshot(f.models.sessionCatalog, {
      sessions: [
        sessionSummary({ sessionId: "unsent", projectPath: "/project", title: "Pi title" }),
      ],
      resolvedHasMoreByProject: {},
    }),
  );
  assertTitle("Pi title");
});

it("maps a staged managed checkout to its owning project before any session catalog entry", () => {
  using f = renderIdentity("unsent", true);
  act(() => {
    f.root.sessionCatalogStore.notePendingManagedWorktree({
      projectPath: "/project",
      worktreePath: "/worktrees/checkout",
      branch: "agent/checkout",
      baseBranch: "main",
      state: "active",
      createdAt: "2026-01-01T00:00:00Z",
    });
    f.root.sessionRegistry.pendingSessions.relocate("unsent", "/worktrees/checkout");
  });
  const nav = screen.getByRole("navigation", { name: "Conversation identity" });
  expect(nav.textContent).toBe("Project›New chat");
  expect(within(nav).getByRole("button", { name: "Project" }).getAttribute("data-tooltip")).toBe(
    "/project",
  );
  expect(f.root.sessionCatalogStore.find("unsent")).toBeUndefined();
});

it("preserves the registry-only fork preview's owner and title without cataloging it", () => {
  using f = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
  });
  f.root.sessionRegistry.pendingSessions.prepareStaged("/project", "source");
  const preview = f.root.sessionRegistry.prepareForkPreview("source", "entry", "Original");
  f.root.navigationStore.selectProjectSession(preview.sessionId);
  render(
    <StoreProvider store={f.root}>
      <ConversationBreadcrumb sessionId={preview.sessionId} />
    </StoreProvider>,
  );
  expect(screen.getByRole("navigation", { name: "Conversation identity" }).textContent).toBe(
    "Project›Fork of Original",
  );
  expect(f.root.sessionCatalogStore.find(preview.sessionId)).toBeUndefined();
  expect(f.root.sessionRegistry.pendingSessions.isStaged(preview.sessionId)).toBe(false);
});

it("follows live title and purpose metadata, and links to Project Chat", async () => {
  using f = renderIdentity();
  const identity = screen.getByRole("navigation", { name: "Conversation identity" });
  expect(identity.textContent).toContain("Project");
  expect(
    within(identity).getByRole("button", { name: "Build identity" }).getAttribute("aria-current"),
  ).toBe("page");
  act(() =>
    applySnapshot(f.models.sessionCatalog, {
      sessions: [
        sessionSummary({ sessionId: "task", projectPath: "/project", title: "Renamed identity" }),
      ],
      resolvedHasMoreByProject: {},
    }),
  );
  expect(identity.textContent).toContain("Renamed identity");
  expect(identity.querySelector('[data-purpose="user"]')).not.toBeNull();
  act(() => {
    f.models.sessionCatalog.find("task")!.purpose = "delegated";
  });
  expect(identity.querySelector('[data-purpose="delegated"]')).not.toBeNull();
  expect(identity.querySelector('[data-purpose="user"]')).toBeNull();
  const openProjectChat = vi
    .spyOn(f.root.navigationStore, "openProjectChat")
    .mockResolvedValue(true);
  await f.user.click(within(identity).getByRole("button", { name: "Project" }));
  expect(openProjectChat).toHaveBeenCalledWith("/project");
});

it("names every conversation in its chat header as the shared surface switches", async () => {
  using f = renderAppShellNavigation();
  const title = () => screen.getByRole("navigation", { name: "Conversation identity" });
  await f.selectSession("alpha");
  expect(title().closest('[data-slot="chat-header"]')).not.toBeNull();
  expect(title().textContent).toBe("alpha›alpha conversation");
  await f.selectSession("beta");
  expect(title().textContent).toBe("beta›beta conversation");
  await f.user.click(screen.getByRole("button", { name: "Open Cake Chat" }));
  expect(title().textContent).toBe("Cake Chat");
  expect(document.querySelector('[data-slot="workspace-native-header"]')!.contains(title())).toBe(
    false,
  );
  expect(title().closest('[data-slot="chat-header"]')).not.toBeNull();
});
