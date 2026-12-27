import { applySnapshot, effect, toSnapshot } from "r-state-tree";
import { describe, expect, it } from "vitest";
import { projectRecord, sessionSummary } from "../fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../renderer-store-fixture";

describe("Project pending-session authority integration", () => {
  // Lookup membership is the cache contract.
  it("keeps pending-conversation lookups reactive across insertion, removal, and ID reuse", () => {
    using fixture = createRendererStoreFixture();
    const pending = fixture.root.sessionRegistry.pendingSessions;
    const observed: Array<ReturnType<typeof pending.conversation>> = [];
    const stop = effect(() => {
      observed.push(pending.conversation("one"));
    });
    try {
      expect(observed.at(-1)).toBeUndefined();
      pending.prepareStaged("/project", "one");
      const first = pending.conversation("one");
      expect(first).toBeDefined();
      expect(observed.at(-1)).toBe(first);

      pending.prepareStaged("/project", "two");
      expect(pending.conversation("one")).toBe(first);
      first!.setName("Renamed");
      expect(pending.conversation("one")?.title).toBe("Renamed");

      fixture.root.sessionRegistry.removeSession("one");
      expect(observed.at(-1)).toBeUndefined();
      expect(pending.conversation("two")).toBeDefined();

      pending.prepareStaged("/project", "one");
      expect(pending.conversation("one")).not.toBe(first);
      expect(observed.at(-1)).toBe(pending.conversation("one"));
    } finally {
      stop();
    }
  });

  // The persisted phase is a structural invariant; visible failure/retry coverage lives in
  // session-management and staged-session-command workflows.
  it("keeps one phase through staging, submission, failure, retry, and materialization", () => {
    using fixture = createRendererStoreFixture();
    const registry = fixture.root.sessionRegistry;
    const pending = registry.pendingSessions;
    const session = pending.prepareStaged("/project", "one");
    const conversation = pending.conversation("one");
    pending.prepareStaged("/project", "two");
    pending.trackFamilyParent("one", "family");
    const phases = () => toSnapshot(pending)?.state?.sessionsById;
    expect(phases()).toEqual({ one: { phase: "staged" }, two: { phase: "staged" } });
    pending.projectSubmission("one", "First turn");
    expect(phases()).toEqual({ one: { phase: "submitting" }, two: { phase: "staged" } });
    expect(pending.isStaged("one")).toBe(false);
    expect(pending.summaries.map(({ sessionId }) => sessionId)).toEqual(["one"]);
    pending.cancelSubmission("one");
    expect(phases()).toEqual({ one: { phase: "staged" }, two: { phase: "staged" } });
    expect(pending.summaries).toEqual([]);
    expect(pending.conversation("one")).toBe(conversation);
    pending.projectSubmission("one", "Retry");
    pending.materialize("one", "/project");
    // A late failure cannot put a materialized identity back into the staged phase.
    pending.cancelSubmission("one");
    expect(phases()).toMatchObject({ one: { phase: "unlisted" }, two: { phase: "staged" } });
    expect(pending.isTemporary("one")).toBe(false);
    expect(pending.canCreateRuntime("one")).toBe(true);
    expect(pending.summaries[0]).toMatchObject({
      title: "Retry",
      familyId: "family",
    });
    expect(registry.findSession("one")).toBe(session);
    expect(pending.conversation("two")).toBeDefined();
    applySnapshot(fixture.models.sessionCatalog, {
      sessions: [sessionSummary({ sessionId: "one", projectPath: "/project" })],
      resolvedHasMoreByProject: {},
    });
    expect(phases()).toEqual({ two: { phase: "staged" } });
    expect(pending.canCreateRuntime("one")).toBe(false);
    expect(registry.findSession("one")).toBe(session);
  });

  it("drops a started session's pending summary once the catalog lists it", () => {
    const sessionId = "00000000-0000-4000-8000-000000000002";
    const projectPath = "/project";
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: projectPath, name: "Project" })],
    });
    const registry = fixture.root.sessionRegistry;
    const pending = registry.pendingSessions;
    const started = pending.prepareStaged(projectPath, sessionId);
    pending.materialize(sessionId, projectPath);
    expect(pending.summaries.map((summary) => summary.sessionId)).toContain(sessionId);
    applySnapshot(fixture.models.sessionCatalog, {
      sessions: [sessionSummary({ sessionId, projectPath })],
      resolvedHasMoreByProject: {},
    });
    expect(pending.summaries.map((summary) => summary.sessionId)).not.toContain(sessionId);
    expect(registry.findSession(sessionId)).toBe(started);
  });
});
