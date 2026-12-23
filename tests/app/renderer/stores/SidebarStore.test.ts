import { describe, expect, it, vi } from "vitest";
import { projectRecord, sessionSummary } from "../fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../renderer-store-fixture";

const active = [
  { projectPath: "/cake", resolved: false },
  { projectPath: "/pi", resolved: false },
];
const archive = (projectPath: string, limit = 10) => ({ projectPath, resolved: true, limit });

describe("Sidebar catalog demand", () => {
  it("limits project Sessions to that project and My Sessions to active lists", () => {
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: "/cake" }), projectRecord({ path: "/pi" })],
      sessions: [sessionSummary({ sessionId: "mine", projectPath: "/cake" })],
    });
    const navigator = fixture.root.workspaceNavigatorStore;
    const scope = vi.spyOn(navigator, "projectPath", "get").mockReturnValue("/pi");
    const list = fixture.root.sidebarStore.sessionListStore;
    navigator.show("sessions");
    expect(list.projectSessionCatalogQueries).toEqual([active[1], archive("/pi", 0)]);
    list.setArchiveExpanded("/cake", true);
    list.setArchiveExpanded("/pi", true);
    expect(list.projectSessionCatalogQueries).toEqual([active[1], archive("/pi")]);
    fixture.root.sidebarStore.sessionSearchStore.show();
    expect(list.projectSessionCatalogQueries).toEqual([...active, archive("/pi")]);
    fixture.root.sidebarStore.sessionSearchStore.close();
    navigator.show("my-sessions");
    expect(list.projectSessionCatalogQueries).toEqual(active);
    scope.mockReturnValue(undefined);
    navigator.show("sessions");
    expect(list.projectSessionCatalogQueries).toEqual([
      active[0],
      archive("/cake"),
      active[1],
      archive("/pi"),
    ]);
  });

  it("keeps visible archives observed under Search sessions, then releases them when the pane closes", () => {
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: "/cake" }), projectRecord({ path: "/pi" })],
    });
    const navigator = fixture.root.workspaceNavigatorStore;
    navigator.show("sessions");
    const list = fixture.root.sidebarStore.sessionListStore;
    list.setArchiveExpanded("/cake", true);
    fixture.root.sidebarStore.sessionSearchStore.show();
    expect(list.projectSessionCatalogQueries).toEqual([
      active[0],
      archive("/cake"),
      active[1],
      archive("/pi", 0),
    ]);
    navigator.close();
    expect(list.projectSessionCatalogQueries).toEqual(active);
  });
});
