/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

function open(sources: readonly PlanUsageSource[], read: Read, tokenUsage?: Client["tokenUsage"]) {
  const fixture = createRendererStoreFixture({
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
  expect(await second.findByText("25% used")).toBeTruthy();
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
  expect(await again.findByText("60% used")).toBeTruthy();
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
  expect(await dialog.findByText("30% used")).toBeTruthy();
  expect(dialog.getByText(account.name)).toBeTruthy();
  expect(dialog.getByText(account.note)).toBeTruthy();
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
  expect(await dialog.findByText("40% used")).toBeTruthy();
  const refresh = dialog.getByRole<HTMLButtonElement>("button", { name: "Refresh" });
  await view.user.click(refresh);
  expect(await dialog.findByText("Usage unavailable")).toBeTruthy();
  expect(dialog.getByText("Claude Code is signed out.")).toBeTruthy();
  expect(dialog.queryByText(/% used/)).toBeNull();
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
  await view.user.selectOptions(page.getByRole("combobox", { name: "Usage section" }), "tokens");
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
  await view.user.selectOptions(page.getByRole("combobox", { name: "Usage section" }), "tokens");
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
