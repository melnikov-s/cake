import { applySnapshot, effect } from "r-state-tree";
import { describe, expect, it } from "vitest";
import { applySessionSignalsUpdate } from "../../../../src/renderer/reducers/SessionSignalsReducer";
import { applySessionCatalogGroupUpdate } from "../../../../src/renderer/reducers/CatalogReducer";
import { projectRecord, sessionSummary } from "../fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../renderer-store-fixture";

// Narrow internal performance contracts: React text assertions cannot detect reference-cache
// churn or unnecessary derivations. Keep real Root composition, Models, and authority reducers.
// Visible ordering/title handoff lives in session-catalog-workflow.test.tsx; pending-worktree
// authority takeover/removal lives in session-identity-workflow.test.tsx.
// Pending submission corrected into another Project, authority takeover during start
// and eventual removal now run through App in remaining-store-finish-workflow.test.tsx.
describe("Session catalog derivation integration", () => {
  it("projects archived relationship cues without list or transcript demand, and updates takeover in cached rows", () => {
    using fixture = createRendererStoreFixture({
      sessions: [
        sessionSummary({
          sessionId: "cached",
          projectPath: "/project",
          purpose: "delegated",
          resolved: true,
        }),
      ],
    });
    applySessionSignalsUpdate(fixture.models.sessionCatalog, {
      _tag: "Snapshot",
      sessions: [],
      purposes: { cached: "user", "cold-archive": "delegated" },
      resolvedSessionIds: ["cached", "cold-archive"],
    });
    expect(fixture.root.sessionCatalogStore.find("cold-archive")).toBeUndefined();
    expect(fixture.root.sessionMetadataStore.isResolved("cold-archive")).toBe(true);
    applySessionSignalsUpdate(fixture.models.sessionCatalog, {
      _tag: "Upserted",
      session: {
        sessionId: "cold-archive",
        projectPath: "/project",
        workingDirectory: "/project",
        running: false,
        unread: false,
      },
    });
    expect(fixture.root.sessionMetadataStore.isResolved("cold-archive")).toBe(false);
    applySessionSignalsUpdate(fixture.models.sessionCatalog, {
      _tag: "Resolved",
      sessionId: "cold-archive",
    });
    expect(fixture.root.sessionMetadataStore.isResolved("cold-archive")).toBe(true);
    applySessionSignalsUpdate(fixture.models.sessionCatalog, {
      _tag: "Removed",
      sessionId: "cold-archive",
    });
    expect(fixture.root.sessionMetadataStore.isResolved("cold-archive")).toBe(false);
    expect(fixture.root.sessionCatalogStore.sessionPurpose("cold-archive")).toBe("delegated");
    expect(fixture.root.sessionCatalogStore.find("cached")?.purpose).toBe("user");
    expect(fixture.root.sidebarStore.sessionListStore.projectSessionCatalogQueries).toEqual([]);
  });

  it("updates cached resolution through background resolve, restore and removal", () => {
    using fixture = createRendererStoreFixture({
      sessions: [sessionSummary({ sessionId: "cached", projectPath: "/project" })],
    });
    const model = fixture.models.sessionCatalog;
    const metadata = fixture.root.sessionMetadataStore;
    applySessionSignalsUpdate(model, { _tag: "Resolved", sessionId: "cached" });
    expect(metadata.isResolved("cached")).toBe(true);
    expect(model.find("cached")?.resolved).toBe(true);
    applySessionSignalsUpdate(model, {
      _tag: "Upserted",
      session: {
        sessionId: "cached",
        projectPath: "/project",
        workingDirectory: "/project",
        running: false,
        unread: false,
      },
    });
    expect(metadata.isResolved("cached")).toBe(false);
    expect(model.find("cached")?.resolved).toBe(false);
    applySessionSignalsUpdate(model, { _tag: "Resolved", sessionId: "cached" });
    applySessionSignalsUpdate(model, { _tag: "Removed", sessionId: "cached" });
    expect(metadata.isResolved("cached")).toBe(false);
    expect(model.find("cached")).toBeUndefined();
  });

  it("derives worktrees without open sessions without loading an archive lane and respects restore/resolve", () => {
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: "/project" })],
    });
    applySnapshot(fixture.models.worktrees, {
      worktrees: [
        {
          projectPath: "/project",
          worktreePath: "/tree",
          branch: "agent/work",
          baseBranch: "main",
          state: "active",
          createdAt: "2026-01-01",
        },
        {
          projectPath: "/project",
          worktreePath: "/gone",
          branch: "agent/gone",
          baseBranch: "main",
          state: "missing",
          createdAt: "2026-01-01",
        },
      ],
    });
    const catalog = fixture.root.sessionCatalogStore;
    expect(fixture.root.sidebarStore.sessionListStore.projectSessionCatalogQueries).toEqual([]);
    expect(catalog.resolvedWorktrees("/project").map((record) => record.worktreePath)).toEqual([
      "/tree",
    ]);
    const session = sessionSummary({
      sessionId: "restored",
      projectPath: "/project",
      workingDirectory: "/tree",
    });
    applySessionCatalogGroupUpdate(
      fixture.models.sessionCatalog,
      { projectPath: "/project", resolved: false },
      { _tag: "Event", revision: 1, event: { _tag: "Upserted", session } },
    );
    expect(catalog.resolvedWorktrees("/project")).toEqual([]);
    applySessionCatalogGroupUpdate(
      fixture.models.sessionCatalog,
      { projectPath: "/project", resolved: false },
      {
        _tag: "Event",
        revision: 2,
        event: {
          _tag: "StatusChanged",
          sessionId: session.sessionId,
          resolved: true,
          unread: false,
        },
      },
    );
    expect(catalog.resolvedWorktrees("/project").map((record) => record.worktreePath)).toEqual([
      "/tree",
    ]);
    applySessionSignalsUpdate(fixture.models.sessionCatalog, {
      _tag: "Snapshot",
      sessions: [
        {
          sessionId: "cold-restored",
          projectPath: "/project",
          workingDirectory: "/tree",
          running: false,
          unread: false,
        },
      ],
    });
    expect(catalog.resolvedWorktrees("/project")).toEqual([]);
    expect(fixture.root.sidebarStore.sessionListStore.projectSessionCatalogQueries).toEqual([]);
    applySessionSignalsUpdate(fixture.models.sessionCatalog, {
      _tag: "Removed",
      sessionId: "cold-restored",
    });
    expect(catalog.resolvedWorktrees("/project").map((record) => record.worktreePath)).toEqual([
      "/tree",
    ]);
  });

  it("reuses a Project group until its authority changes", () => {
    const projectPath = "/project";
    const older = sessionSummary({ sessionId: "older", projectPath });
    const newer = sessionSummary({
      sessionId: "newer",
      projectPath,
      modifiedAt: "2026-01-02T00:00:00.000Z",
    });
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: projectPath, name: "Project" })],
      sessions: [newer, older],
    });
    const store = fixture.root.sessionCatalogStore;
    const firstGroup = store.projectSessions(projectPath);
    expect(store.projectSessions(projectPath)).toBe(firstGroup);
    expect(store.find("newer")).toBe(firstGroup[0]);

    applySessionCatalogGroupUpdate(
      fixture.models.sessionCatalog,
      { projectPath, resolved: false },
      {
        _tag: "Event",
        revision: 1,
        event: {
          _tag: "Upserted",
          session: sessionSummary({
            sessionId: "newest",
            projectPath,
            modifiedAt: "2026-01-03T00:00:00.000Z",
          }),
        },
      },
    );
    const nextGroup = store.projectSessions(projectPath);
    expect(nextGroup).not.toBe(firstGroup);
    expect(store.projectSessions(projectPath)).toBe(nextGroup);
    expect(store.find("newest")).toBe(nextGroup[0]);
  });

  it("does not rederive another Project group for metadata or resolution updates", () => {
    const projectPath = "/project";
    const original = sessionSummary({ sessionId: "project-session", projectPath });
    using fixture = createRendererStoreFixture({
      projects: [
        projectRecord({ path: projectPath, name: "Project" }),
        projectRecord({ path: "/other", name: "Other" }),
      ],
      sessions: [original, sessionSummary({ sessionId: "other-session", projectPath: "/other" })],
    });
    let otherProjectDerivations = 0;
    const stop = effect(() => {
      fixture.root.sessionCatalogStore
        .projectSessions("/other")
        .map(({ sessionId, title }) => [sessionId, title]);
      otherProjectDerivations += 1;
    });
    try {
      const updated = { ...original, title: "Updated", modifiedAt: "2026-01-03T00:00:00.000Z" };
      applySessionCatalogGroupUpdate(
        fixture.models.sessionCatalog,
        { projectPath, resolved: false },
        { _tag: "Event", revision: 1, event: { _tag: "Upserted", session: updated } },
      );
      applySessionCatalogGroupUpdate(
        fixture.models.sessionCatalog,
        { projectPath, resolved: false },
        {
          _tag: "Event",
          revision: 2,
          event: {
            _tag: "StatusChanged",
            sessionId: original.sessionId,
            resolved: true,
            unread: false,
          },
        },
      );
      applySessionCatalogGroupUpdate(
        fixture.models.sessionCatalog,
        { projectPath, resolved: true },
        {
          _tag: "Event",
          revision: 1,
          event: { _tag: "Upserted", session: { ...updated, resolved: true } },
        },
      );
      expect(otherProjectDerivations).toBe(1);
    } finally {
      stop();
    }
  });
});
