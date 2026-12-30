/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type StoreSnapshot, toSnapshot } from "r-state-tree";
import { observer, StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PlanUsage, PlanUsageSource } from "../../../src/contracts/models/plan-usage";
import type { Client } from "../../../src/renderer/client/Client";
import { AppSurface } from "../../../src/renderer/components/app-surface";
import { AppSurfaceHeader } from "../../../src/renderer/components/app-surface-header";
import { ProjectRail } from "../../../src/renderer/components/project-rail";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

type Read = Client["planUsage"]["read"];
const claude = { id: "cake.claude", name: "Claude" };
const antigravity = { id: "cake.antigravity", name: "Antigravity" };
const codex = { id: "openai-codex", name: "Codex", page: "https://chatgpt.com/settings/usage" };
const limits = (usedPercent: number, age = 0) => ({
  status: "read" as const,
  readAt: Date.now() - age,
  limits: [
    { name: "Week", scope: "Fable", usedPercent, resetsAt: "2030-01-02T09:00:00Z" },
    { name: "5 hours", usedPercent: 0 },
  ],
});

function open(
  sources: readonly PlanUsageSource[],
  read: Read,
  tokenUsage?: Client["tokenUsage"],
  snapshot?: StoreSnapshot,
) {
  const fixture = createRendererStoreFixture({
    ...(snapshot ? { snapshot } : null),
    client: {
      planUsage: { list: async () => sources, read },
      ...(tokenUsage ? { tokenUsage } : null),
    },
  });
  const Shell = observer(function Shell() {
    return fixture.root.appShellStore.surface === "usage" ? (
      <>
        <AppSurfaceHeader />
        <AppSurface browserMode={false} />
      </>
    ) : (
      <ProjectRail />
    );
  });
  const view = render(
    <StoreProvider store={fixture.root}>
      <Shell />
    </StoreProvider>,
  );
  const user = userEvent.setup();
  const show = async () => {
    await user.click(screen.getByRole("button", { name: "Plan usage" }));
    return within(await screen.findByRole("region", { name: "Plan usage" }));
  };
  return {
    user,
    show,
    /** What the window saves for its next launch. */
    saved: (): StoreSnapshot => JSON.parse(JSON.stringify(toSnapshot(fixture.root))),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

it("reads only when opened, and shows each provider as it answers", async () => {
  let answer!: (usage: PlanUsage) => void;
  const slow = new Promise<PlanUsage>((resolve) => (answer = resolve));
  const read = vi.fn<Read>(({ id }) =>
    id === claude.id ? slow : Promise.resolve(limits(24.6, 5 * 60_000)),
  );
  using view = open([claude, antigravity], read);
  expect(read).not.toHaveBeenCalled();
  const dialog = await view.show();
  const second = within(await dialog.findByRole("region", { name: "Antigravity" }));
  expect(await second.findByText("25%")).toBeTruthy();
  expect(second.getByText("Updated 5 min ago")).toBeTruthy();
  // The second limit names no reset, so nothing is said about one.
  expect(second.getAllByText(/^Resets/)).toHaveLength(1);
  const first = within(dialog.getByRole("region", { name: "Claude" }));
  expect(first.getByRole("status", { name: "Reading Claude usage" })).toBeTruthy();

  // Closing doesn't stop a read, so opening again doesn't start another.
  await view.user.click(screen.getByRole("button", { name: "Back to chat" }));
  expect(screen.queryByRole("region", { name: "Plan usage" })).toBeNull();
  const again = await view.show();
  answer(limits(60));
  expect(await again.findByText("60%")).toBeTruthy();
  expect(read.mock.calls.filter(([{ id }]) => id === claude.id)).toHaveLength(1);
});

it("says whose limits Codex's are, and links to OpenAI's page when it can't tell", async () => {
  const account = { name: "ada@example.com · Plus", note: "Codex’s own sign-in." };
  const read = vi
    .fn<Read>()
    .mockResolvedValueOnce({ ...limits(30), account })
    .mockResolvedValueOnce({
      status: "unavailable",
      readAt: Date.now(),
      reason: "Codex is signed out.",
    });
  using view = open([codex], read);
  const dialog = await view.show();
  expect(await dialog.findByText("30%")).toBeTruthy();
  expect(dialog.getByText(account.name)).toBeTruthy();
  expect(
    dialog.getByRole("button", { name: "About Codex account" }).getAttribute("aria-description"),
  ).toBe(account.note);
  expect(dialog.queryByRole("link")).toBeNull();

  await view.user.click(dialog.getByRole("button", { name: "Refresh" }));
  const link = await dialog.findByRole("link", { name: "Manage usage" });
  expect(link.getAttribute("href")).toBe(codex.page);
  expect(dialog.getByText("Codex is signed out.")).toBeTruthy();
  expect(dialog.queryByText(account.name)).toBeNull();
});

it("replaces old numbers when a refresh fails, and says why", async () => {
  const read = vi
    .fn<Read>()
    .mockResolvedValueOnce(limits(40))
    .mockResolvedValueOnce({
      status: "unavailable",
      readAt: Date.now(),
      reason: "Claude Code is signed out.",
    })
    .mockRejectedValueOnce(new Error("Cake is not connected."));
  using view = open([claude], read);
  const dialog = await view.show();
  expect(await dialog.findByText("40%")).toBeTruthy();
  const refresh = dialog.getByRole<HTMLButtonElement>("button", { name: "Refresh" });
  await view.user.click(refresh);
  expect(await dialog.findByText("Usage unavailable")).toBeTruthy();
  expect(dialog.getByText("Claude Code is signed out.")).toBeTruthy();
  expect(dialog.queryByText(/%$/)).toBeNull();
  await waitFor(() => expect(refresh.disabled).toBe(false));
  await view.user.click(refresh);
  expect(await dialog.findByText("Cake is not connected.")).toBeTruthy();
  expect(read.mock.calls.map(([request]) => request.refresh)).toEqual([false, true, true]);
});

it("keeps period-only counts out of charts and clears the previous range when empty", async () => {
  const cell = {
    sessionId: "s",
    project: "p",
    kind: "project-chat" as const,
    model: "unknown",
    tokens: { input: 123, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const until = Date.now();
  using view = open([], async () => limits(0), {
    read: async ({ period }) => ({
      projects: [{ id: "p", name: "Garden" }],
      cells: period === "today" ? [] : [cell, { ...cell, at: until - 1 }],
      missing: [],
      withoutMessages: [],
      since: until - 86400000,
      until,
    }),
  });
  const page = await view.show();
  await view.user.click(page.getByRole("tab", { name: "Token usage" }));
  expect(await page.findByText(/leave out 123 tokens without a time/)).toBeTruthy();
  expect(page.getByText("246", { selector: "dd" })).toBeTruthy();
  expect(page.getByRole("slider", { name: "By day" }).getAttribute("aria-valuetext")).toContain(
    "123 tokens",
  );
  expect(page.getByText("Unknown", { selector: "dd" })).toBeTruthy();
  await view.user.selectOptions(page.getByRole("combobox", { name: "Period" }), "today");
  expect(await page.findByText("No recorded usage for this selection.")).toBeTruthy();
  expect(page.queryByRole("slider")).toBeNull();
  expect(page.queryByText("Garden")).toBeNull();
});

it("keeps the last token numbers while it reads, and only drops them if another period fails", async () => {
  const until = Date.now();
  const cell = {
    sessionId: "s",
    at: until - 1,
    project: "p",
    kind: "project-chat" as const,
    model: "m",
    tokens: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const report = (costUsd: number) => ({
    projects: [{ id: "p", name: "Garden" }],
    cells: [{ ...cell, costUsd }],
    missing: [],
    withoutMessages: [],
    since: until - 86400000,
    until,
  });
  const answers: PromiseWithResolvers<ReturnType<typeof report>>[] = [];
  using view = open([], async () => limits(0), {
    read: () => {
      const answer = Promise.withResolvers<ReturnType<typeof report>>();
      answers.push(answer);
      return answer.promise;
    },
  });
  const page = await view.show();
  await view.user.click(page.getByRole("tab", { name: "Token usage" }));
  expect(page.getByRole("status", { name: "Reading saved sessions in progress" })).toBeTruthy();
  answers[0]?.resolve(report(3));
  expect(await page.findAllByText("$3.00")).not.toHaveLength(0);

  await view.user.click(page.getByRole("button", { name: "Refresh" }));
  expect(page.getByRole("status", { name: "Updating" })).toBeTruthy();
  expect(page.getAllByText("$3.00")).not.toHaveLength(0);
  answers[1]?.reject(new Error("The disk is gone."));
  expect(await page.findByText("The disk is gone.")).toBeTruthy();
  expect(page.getAllByText("$3.00")).not.toHaveLength(0);

  await view.user.click(page.getByRole("button", { name: "Try again" }));
  answers[2]?.resolve(report(4));
  expect(await page.findAllByText("$4.00")).not.toHaveLength(0);
  expect(page.queryByText("The disk is gone.")).toBeNull();

  await view.user.selectOptions(page.getByRole("combobox", { name: "Period" }), "today");
  expect(page.getAllByText("$4.00")).not.toHaveLength(0);
  answers[3]?.reject(new Error("Still gone."));
  expect(await page.findByText("Still gone.")).toBeTruthy();
  expect(page.queryByText("$4.00")).toBeNull();
});

it("leaves out a provider without a plan", async () => {
  using view = open([claude], async () => ({ status: "none" }));
  const dialog = await view.show();
  expect(await dialog.findByText("No plan limits to show.")).toBeTruthy();
  expect(dialog.queryByText("Claude")).toBeNull();
});

it("switches between the two pages with tabs, also from the keyboard", async () => {
  const scan = vi.fn<Client["tokenUsage"]["read"]>(() => new Promise(() => {}));
  using view = open([claude], async () => limits(40), { read: scan });
  const page = await view.show();
  const [first, second] = within(page.getByRole("tablist", { name: "Usage" })).getAllByRole("tab");
  expect(first?.getAttribute("aria-selected")).toBe("true");
  expect(page.getByRole("tabpanel", { name: "Account limits" })).toBeTruthy();
  expect(await page.findByText("40%")).toBeTruthy();
  first?.focus();
  await view.user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(second);
  // Reading tokens takes a scan, so looking at the tab isn't enough.
  expect(scan).not.toHaveBeenCalled();
  await view.user.keyboard("{Enter}");
  expect(page.getByRole("tabpanel", { name: "Token usage" })).toBeTruthy();
  expect(document.activeElement).toBe(second);
  expect(page.queryByText("40%")).toBeNull();
  await view.user.click(first!);
  expect(page.getByText("40%")).toBeTruthy();
});

it("draws the limits it knows from last time, and fills each agent when it answers", async () => {
  const account = { name: "ada@example.com", note: "Its own sign-in." };
  let saved: StoreSnapshot;
  {
    using view = open([claude, codex], async () => ({ ...limits(37), account }));
    const page = await view.show();
    expect(await page.findAllByText("37%")).toHaveLength(2);
    saved = view.saved();
  }
  const kept = JSON.stringify(saved.children?.planUsageStore);
  expect(kept).toContain("Fable");
  expect(kept).not.toMatch(/ada@example|37|2030/);

  const answers = new Map<string, (usage: PlanUsage) => void>();
  using view = open(
    [claude, codex],
    ({ id }) => new Promise((resolve) => answers.set(id, resolve)),
    undefined,
    saved,
  );
  const page = await view.show();
  await waitFor(() => expect(answers.size).toBe(2));
  const agent = (name: string) => within(page.getByRole("region", { name }));
  for (const name of ["Claude", "Codex"]) {
    expect(agent(name).getByText("Fable")).toBeTruthy();
    expect(agent(name).getByText("5 hours")).toBeTruthy();
    expect(agent(name).queryByText(/%/)).toBeNull();
    expect(agent(name).queryByRole("meter")).toBeNull();
  }
  const row = agent("Claude").getAllByRole("listitem")[0];
  answers.get(claude.id)?.(limits(60));
  expect(await agent("Claude").findByText("60%")).toBeTruthy();
  expect(agent("Claude").getAllByRole("listitem")[0]).toBe(row);
  expect(
    agent("Claude").getByRole("meter", { name: "Claude Week Fable" }).getAttribute("aria-valuenow"),
  ).toBe("60");
  expect(agent("Codex").queryByText(/%/)).toBeNull();
  expect(agent("Codex").getByRole("status", { name: "Reading Codex usage" })).toBeTruthy();
});

it("keeps a limit's bar during a refresh, and moves the same bar to the new value", async () => {
  let answer!: (usage: PlanUsage) => void;
  const read = vi
    .fn<Read>()
    .mockResolvedValueOnce(limits(40))
    .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  using view = open([claude], read);
  const page = await view.show();
  const meter = await page.findByRole("meter", { name: "Claude Week Fable" });
  await view.user.click(page.getByRole("button", { name: "Refresh" }));
  expect(page.getByRole("status", { name: "Reading Claude usage" })).toBeTruthy();
  expect(page.getByText("40%")).toBeTruthy();
  expect(meter.getAttribute("aria-valuenow")).toBe("40");
  answer(limits(95));
  expect(await page.findByText("95%")).toBeTruthy();
  expect(page.getByRole("meter", { name: "Claude Week Fable" })).toBe(meter);
  expect(meter.getAttribute("aria-valuenow")).toBe("95");
});

it("draws the token page before its numbers, without a number that could be real", async () => {
  const until = Date.now();
  const answer = Promise.withResolvers<Awaited<ReturnType<Client["tokenUsage"]["read"]>>>();
  using view = open([], async () => limits(0), { read: () => answer.promise });
  const page = await view.show();
  await view.user.click(page.getByRole("tab", { name: "Token usage" }));
  const headings = () => page.getAllByRole("heading").map(({ textContent }) => textContent);
  const drawn = headings();
  expect(drawn).toEqual([
    "By day",
    "By time of day",
    "Cost per message",
    "What the average message pays for",
    "Median cost, counted apart",
    "Cost by project",
  ]);
  const costs = within(page.getByRole("region", { name: "Cost per message" }));
  expect(costs.getAllByRole("term").map((term) => term.textContent)).toEqual(["Median", "Average"]);
  expect(costs.getAllByRole("definition").map((value) => value.textContent)).toEqual(["", ""]);
  const day = page.getByRole("region", { name: "By day" });
  const labels = within(day).getAllByText(/^[A-Z][a-z]{2} \d+$/).length;
  const bars = () => Array.from(day.querySelectorAll<HTMLElement>("[data-slot=chart-bar]"));
  const first = bars();
  expect(first).toHaveLength(8);
  expect(first.every((bar) => bar.style.height === "0px")).toBe(true);
  expect(page.getByText("200–400K")).toBeTruthy();
  expect(page.queryByRole("slider")).toBeNull();
  // Only the axis starts at zero.
  expect(page.queryAllByText(/^\$/).every(({ textContent }) => textContent === "$0")).toBe(true);
  expect(page.queryByText(/^0/, { selector: "dd, td, li span" })).toBeNull();

  answer.resolve({
    projects: [{ id: "p", name: "Garden" }],
    cells: [
      {
        sessionId: "s",
        at: until - 1,
        project: "p",
        kind: "project-chat",
        model: "m",
        tokens: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
        costUsd: 4,
      },
    ],
    missing: [],
    withoutMessages: [],
    since: until - 7 * 86_400_000,
    until,
  });
  expect(await page.findByText("$4.00", { selector: "dd" })).toBeTruthy();
  expect(headings()).toEqual(drawn);
  expect(costs.getByText("No message has a known cost.")).toBeTruthy();
  expect(costs.queryByRole("definition")).toBeNull();
  expect(within(day).getAllByText(/^[A-Z][a-z]{2} \d+$/)).toHaveLength(labels);
  expect(bars()).toEqual(first);
  expect(first.at(-1)?.style.height).toBe("100%");
});
