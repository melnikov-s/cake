/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { StoreProvider } from "r-state-tree/react";
import { ProjectRail } from "../../../src/renderer/components/project-rail";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { projectRecord } from "./fixtures/catalog-fixtures";

afterEach(cleanup);

function setup(
  projects = [projectRecord({ path: "/cake", name: "Cake" }), projectRecord({ path: "/docs" })],
) {
  const fixture = createRendererStoreFixture({ projects });
  const chooseProject = vi
    .spyOn(fixture.root.navigationStore, "chooseProject")
    .mockResolvedValue(undefined);
  render(
    <StoreProvider store={fixture.root}>
      <ProjectRail />
    </StoreProvider>,
  );
  const rail = screen.getByRole("navigation", { name: "Projects and global utilities" });
  return {
    chooseProject,
    rail,
    heading: rail.querySelector<HTMLElement>('[data-slot="navigation-rail-section"]')!,
    projects: within(rail).getByRole("region", { name: "Projects" }),
    [Symbol.dispose]() {
      cleanup();
      fixture[Symbol.dispose]();
    },
  };
}

it("keeps Cake Chat first outside the scrolling list even with no projects or recents", async () => {
  using f = setup([]);
  const rail = within(f.rail);
  expect(rail.queryByRole("region", { name: "Recents" })).toBeNull();
  expect(within(f.projects).queryByRole("button")).toBeNull();
  const chat = rail.getByRole("button", { name: "Open Cake Chat" });
  expect(chat.closest('[data-slot="project-rail-scroll"]')).toBeNull();
  expect(rail.getAllByRole("button").slice(0, 3)).toEqual([
    chat,
    rail.getByRole("button", { name: "New session" }),
    rail.getByRole("button", { name: "Search sessions" }),
  ]);
  await userEvent.setup().tab();
  expect(document.activeElement).toBe(chat);
});

it("separates primary actions, the labelled project list and quieter utilities", () => {
  using f = setup();
  const rail = within(f.rail);
  const order = (name: string | RegExp) => rail.getByRole("button", { name });
  const position = (a: Element, b: Element) => a.compareDocumentPosition(b);
  // New session and Search stay at the top with Cake Chat; utilities stay at the bottom.
  expect(position(order("New session"), f.heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(
    position(order("Search sessions"), f.heading) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(position(f.heading, order("Settings")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(f.heading.textContent).toContain("Projects");
  // Content rows are full-strength; actions and utilities inherit the quieter rail tone.
  expect(order("Open Cake Chat").classList.contains("text-foreground")).toBe(true);
  expect(order("Open Project Chat for Cake").classList.contains("text-foreground")).toBe(true);
  expect(order("New session").classList.contains("text-foreground")).toBe(false);
  expect(order("Settings").classList.contains("text-foreground")).toBe(false);
  expect(order("Settings").classList.contains("h-7")).toBe(true);
  expect(order("Open Project Chat for Cake").classList.contains("h-8")).toBe(true);
  // Browser sharing is a status icon with a dot, not a labelled row; its name carries status.
  const sharing = rail.getByRole("button", { name: /^Browser sharing:/ });
  expect(sharing.querySelector('[data-slot="icon-button-label"]')).toBeNull();
  expect(sharing.querySelector(".rounded-full")).not.toBeNull();
  // Only project artwork was reduced by the hierarchy change. Keep navigation glyphs
  // at their existing 18px size, without undoing compact targets or label inheritance.
  for (const name of [
    "Open Cake Chat",
    "New session",
    "Search sessions",
    "Artifacts",
    "Automations",
    "Settings",
    /^Browser sharing:/,
  ]) {
    const button = order(name);
    const glyph = button.querySelector("svg")!;
    expect(glyph.getAttribute("width")).toBe("18");
    expect(glyph.getAttribute("height")).toBe("18");
    const label = button.querySelector('[data-slot="icon-button-label"]');
    expect(label?.classList.contains("font-semibold")).not.toBe(true);
    expect(label?.classList.contains("text-foreground")).not.toBe(true);
  }
  for (const name of ["Open Cake Chat", "New session", "Search sessions"])
    expect(order(name).classList.contains("h-8")).toBe(true);
  for (const name of ["Artifacts", "Automations", "Settings"])
    expect(order(name).classList.contains("h-7")).toBe(true);
});

it("puts Add project on the Projects heading", async () => {
  using f = setup();
  const add = within(f.heading).getByRole("button", { name: "Add project" });
  expect(within(f.projects).queryByRole("button", { name: "Add project" })).toBeNull();
  expect(add.querySelector("svg")!.getAttribute("width")).toBe("18");
  const glyph = add.querySelector("svg")!.outerHTML;
  const user = userEvent.setup();
  await user.tab();
  expect(f.rail.getAttribute("data-expanded")).toBe("true");
  expect(add.querySelector("svg")!.outerHTML).toBe(glyph);
  expect(within(f.heading).getAllByRole("button")).toEqual([add]);
  expect(add.querySelector("button, a, [tabindex]")).toBeNull();
  await user.click(within(add).getByText("Projects"));
  expect(f.chooseProject).toHaveBeenCalledTimes(1);
  await user.click(add.querySelector("svg")!);
  expect(f.chooseProject).toHaveBeenCalledTimes(2);
  await user.keyboard("{Enter}");
  expect(f.chooseProject).toHaveBeenCalledTimes(3);
  await user.keyboard(" ");
  expect(f.chooseProject).toHaveBeenCalledTimes(4);
});
