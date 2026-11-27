/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { TutorMindMap } from "../../../src/contracts/tutor/tutor-mind-map";
import {
  mindMapNodeHeight,
  mindMapNodeWidth,
  tutorMindMapLayout,
  tutorMindMapMasteryColor,
} from "../../../src/renderer/components/tutor/tutor-mind-map-layout";
import { TutorMindMapPanel } from "../../../src/renderer/components/tutor/tutor-mind-map-panel";

const skillId = "00000000-0000-4000-8000-000000000011";
const map: TutorMindMap = {
  itemId: "00000000-0000-4000-8000-000000000001",
  chapterId: "00000000-0000-4000-8000-000000000002",
  nodes: [
    {
      id: "basis",
      label: "Basis",
      summary: "A minimal spanning set.",
      level: 3,
      source: { start: 80, startLabel: "76", label: "pp. 76–79" },
      skillId,
    },
    { id: "span", label: "Span", summary: "All linear combinations.", level: 4 },
    { id: "independence", label: "Independence", summary: "No redundant vectors.", level: 1 },
    { id: "coordinates", label: "Coordinates", summary: "Coefficients in a basis.", level: 0 },
  ],
  edges: [
    { from: "span", to: "basis" },
    { from: "independence", to: "basis", relation: "prerequisite" },
    { from: "basis", to: "coordinates" },
    { from: "coordinates", to: "span", relation: "related" },
  ],
  updatedAt: 100,
};

afterEach(cleanup);

it("layers prerequisites without overlap, leaves associations unranked and assigns all mastery tokens", () => {
  const layout = tutorMindMapLayout(map);
  const byId = new Map(layout.nodes.map(({ node, ...position }) => [node.id, position]));
  expect(byId.get("span")?.rank).toBe(0);
  expect(byId.get("independence")?.rank).toBe(0);
  expect(byId.get("basis")?.rank).toBe(1);
  expect(byId.get("coordinates")?.rank).toBe(2);
  expect(tutorMindMapLayout(map)).toEqual(layout);
  for (const position of layout.nodes) {
    expect(position.x).toBeGreaterThanOrEqual(0);
    expect(position.y).toBeGreaterThanOrEqual(0);
    expect(position.x + mindMapNodeWidth).toBeLessThan(layout.width);
    expect(position.y + mindMapNodeHeight).toBeLessThan(layout.height);
  }
  expect(byId.get("span")!.x + mindMapNodeWidth).toBeLessThan(byId.get("independence")!.x);
  expect([0, 1, 2, 3, 4, 5].map(tutorMindMapMasteryColor)).toEqual([
    "muted-foreground",
    "warning",
    "accent",
    "accent",
    "success",
    "success",
  ]);
});

it("inspects by keyboard with live mastery, and invokes drill, citation and center navigation", async () => {
  const user = userEvent.setup();
  const drill = vi.fn();
  const jump = vi.fn();
  function Fixture() {
    const [selected, select] = useState<string | null>(null);
    const [expanded, expand] = useState(false);
    return (
      <TutorMindMapPanel
        map={map}
        skills={[{ id: skillId, level: 5 }]}
        selectedNodeId={selected}
        onSelectNode={select}
        onGenerate={() => {}}
        onDrill={drill}
        onJumpToPage={jump}
        expanded={expanded}
        onToggleExpanded={() => expand(!expanded)}
      />
    );
  }
  render(<Fixture />);
  const graph = screen.getByRole("region", { name: "Prerequisite graph" });
  const basis = within(graph).getByRole("button", { name: "Basis, mastery 5 out of 5" });
  expect(graph.querySelectorAll("path[marker-end]")).toHaveLength(3);
  expect(graph.querySelectorAll("path[marker-end][stroke-dasharray]")).toHaveLength(1);
  basis.focus();
  await user.keyboard("{Enter}");
  expect(basis.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("A minimal spanning set.")).toBeTruthy();
  expect(screen.getByText("5/5 · Can teach it")).toBeTruthy();
  expect(screen.getByText("Prerequisites: Span, Independence")).toBeTruthy();
  expect(screen.getByText("Source: pp. 76–79")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Drill in Tutor" }));
  expect(drill).toHaveBeenCalledWith(map.nodes[0]);
  await user.click(screen.getByRole("button", { name: "Jump to p. 76" }));
  expect(jump).toHaveBeenCalledWith(80);

  await user.click(screen.getByRole("button", { name: "Expand to Center" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back to Tutor Chat" }));
  const before = Number(
    within(graph).getByRole("group", { name: "Concepts" }).getAttribute("width"),
  );
  await user.click(screen.getByRole("button", { name: "Zoom in" }));
  const after = Number(
    within(graph).getByRole("group", { name: "Concepts" }).getAttribute("width"),
  );
  expect(after).toBeGreaterThan(before);
  await user.click(screen.getByRole("button", { name: "Back to Tutor Chat" }));
  expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
  expect(screen.getByText("A minimal spanning set.")).toBeTruthy();
});

it("offers generation before a map exists and does not offer a topic page jump", async () => {
  const user = userEvent.setup();
  const onGenerate = vi.fn();
  const props = {
    skills: [],
    selectedNodeId: "basis",
    onSelectNode: vi.fn(),
    onGenerate,
    onDrill: vi.fn(),
    onJumpToPage: vi.fn(),
    expanded: false,
    onToggleExpanded: vi.fn(),
  };
  const { rerender } = render(<TutorMindMapPanel {...props} map={null} />);
  await user.click(screen.getByRole("button", { name: "Generate Mind Map" }));
  expect(onGenerate).toHaveBeenCalledOnce();

  const { chapterId: _chapter, ...topic } = map;
  rerender(<TutorMindMapPanel {...props} map={topic} />);
  expect(screen.queryByRole("button", { name: /Jump to/ })).toBeNull();
});
