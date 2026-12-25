/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  InsetDisclosures,
  type InsetDisclosureSection,
} from "../../../src/renderer/components/ui/inset-disclosures";
import { Button } from "../../../src/renderer/components/ui/button";
import { ChatIcon } from "../../../src/renderer/components/ui/icons";

afterEach(cleanup);

const onOpen = vi.fn();
const sections = (activity = 3, attention = 2): InsetDisclosureSection[] =>
  [
    { id: "activity", label: "Activity", count: activity, regionLabel: "Running work" },
    { id: "attention", label: "Needs attention", count: attention, regionLabel: "Queued review" },
  ]
    .filter((section) => section.count > 0)
    .map((section) => ({
      ...section,
      icon: <ChatIcon />,
      summary: section.id === "activity" ? "running" : "to-dos",
      accessibleLabel: `${section.label}, ${section.count}`,
      onOpen,
      renderContent: () => <Button>Open {section.label} item</Button>,
    }));

it("expands exclusively and collapses without consuming work", async () => {
  const user = userEvent.setup();
  render(<InsetDisclosures sections={sections()} />);
  const activity = screen.getByRole("button", { name: "Activity, 3" });
  const attention = screen.getByRole("button", { name: "Needs attention, 2" });
  expect(activity.getAttribute("aria-expanded")).toBe("false");
  await user.click(activity);
  expect(screen.getByRole("region", { name: "Running work" }).id).toBe(
    activity.getAttribute("aria-controls"),
  );
  await user.click(attention);
  expect(activity.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("region", { name: "Queued review" })).toBeTruthy();
  await user.click(attention);
  expect(screen.queryByRole("region")).toBeNull();
  expect(attention.textContent).toContain("2");
});

it("supports native activation, header navigation and panel Escape without intercepting composer Escape", async () => {
  const user = userEvent.setup();
  render(
    <>
      <InsetDisclosures sections={sections()} />
      <textarea aria-label="Composer" />
    </>,
  );
  const activity = screen.getByRole("button", { name: "Activity, 3" });
  const attention = screen.getByRole("button", { name: "Needs attention, 2" });
  activity.focus();
  await user.keyboard("{Enter}{ArrowDown}");
  expect(document.activeElement).toBe(attention);
  await user.keyboard(" ");
  expect(attention.getAttribute("aria-expanded")).toBe("true");
  for (const key of ["{ArrowDown}", "{Home}", "{ArrowUp}", "{End}"]) {
    await user.keyboard(key);
    expect(document.activeElement).toBe(
      key === "{ArrowDown}" || key === "{Home}" ? activity : attention,
    );
  }
  screen.getByRole("button", { name: "Open Needs attention item" }).focus();
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(attention);
  expect(attention.getAttribute("aria-expanded")).toBe("false");
  await user.keyboard("{Enter}");
  const composer = screen.getByRole("textbox");
  await user.type(composer, "Unsent draft");
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(composer);
  expect(attention.getAttribute("aria-expanded")).toBe("true");
  expect((composer as HTMLTextAreaElement).value).toBe("Unsent draft");
});

it("retains collapse and focus across live totals, empty/repopulated sections and sibling updates", async () => {
  const user = userEvent.setup();
  const view = render(
    <>
      <InsetDisclosures sections={sections()} />
      <textarea aria-label="Composer" />
    </>,
  );
  const activity = screen.getByRole("button", { name: "Activity, 3" });
  await user.click(activity);
  await user.click(activity);
  const composer = screen.getByRole("textbox");
  composer.focus();
  view.rerender(
    <>
      <InsetDisclosures sections={sections(4, 7)} />
      <textarea aria-label="Composer" />
    </>,
  );
  expect(document.activeElement).toBe(composer);
  expect(screen.queryByRole("region")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Activity, 4" }));
  view.rerender(<InsetDisclosures sections={sections(0, 7)} />);
  expect(screen.queryByRole("region")).toBeNull();
  view.rerender(<InsetDisclosures sections={sections(1, 7)} />);
  expect(screen.queryByRole("region")).toBeNull();
  view.rerender(<InsetDisclosures sections={sections(0, 0)} />);
  expect(screen.queryByRole("button")).toBeNull();
});

it("surfaces compact activity and inline preview on one floating strip with left/right navigation", async () => {
  const user = userEvent.setup();
  render(
    <InsetDisclosures
      sections={[
        {
          id: "activity",
          label: "Activity",
          count: 1,
          compactLabel: "1 running",
          icon: <ChatIcon />,
          summary: "running",
          accessibleLabel: "Activity · 1 running",
          regionLabel: "Running work",
          renderContent: () => <Button>Inspect running</Button>,
        },
        {
          id: "attention",
          label: "Needs attention",
          count: 1,
          preview: "Resolve the interrupted main rebase",
          icon: <ChatIcon />,
          summary: "to-dos",
          accessibleLabel: "Needs attention · 1 to-dos",
          regionLabel: "Needs attention",
          renderContent: () => <Button>Open attention</Button>,
        },
      ]}
    />,
  );
  const activity = screen.getByRole("button", { name: "Activity · 1 running" });
  const attention = screen.getByRole("button", { name: "Needs attention · 1 to-dos" });
  expect(activity.textContent).toContain("1 running");
  expect(attention.textContent).toContain("Resolve the interrupted main rebase");
  activity.focus();
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(attention);
  await user.keyboard("{ArrowLeft}");
  expect(document.activeElement).toBe(activity);
});

it("runs a direct section from the strip, and returns to the list without it", async () => {
  const user = userEvent.setup();
  const onActivate = vi.fn();
  const [activity, attention] = sections(1, 1);
  const direct = (extra?: Partial<InsetDisclosureSection>) => [
    activity!,
    {
      ...attention!,
      preview: "Choose shortcut",
      accessibleLabel: "Open Choose shortcut",
      tooltip: "Which shortcut?",
      arrivals: new Set(["one"]),
      onActivate,
      ...extra,
    },
  ];
  const view = render(<InsetDisclosures sections={direct()} />);
  const strip = screen.getByRole("button", { name: "Open Choose shortcut" });
  expect(screen.queryByRole("region")).toBeNull();
  expect(strip.hasAttribute("aria-expanded")).toBe(false);
  expect(strip.hasAttribute("aria-controls")).toBe(false);
  await user.hover(strip);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Which shortcut?");
  await user.click(strip);
  await user.keyboard("{Enter} ");
  expect(onActivate).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("region")).toBeNull();

  view.rerender(<InsetDisclosures sections={direct({ busy: true })} />);
  await user.click(strip);
  await user.keyboard("{Enter}");
  expect(onActivate).toHaveBeenCalledTimes(3);
  expect(document.activeElement).toBe(strip);

  // The same trigger keeps focus as the section changes between its two modes.
  const list = { onActivate: undefined, tooltip: undefined, arrivals: new Set(["two"]) };
  view.rerender(<InsetDisclosures sections={direct(list)} />);
  expect(strip.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("region", { name: "Queued review" })).toBeTruthy();
  view.rerender(<InsetDisclosures sections={direct()} />);
  expect(screen.queryByRole("region")).toBeNull();
  expect(document.activeElement).toBe(strip);
});
