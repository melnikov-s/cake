/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PlanUsage, PlanUsageSource } from "../../../src/contracts/models/plan-usage";
import type { Client } from "../../../src/renderer/client/Client";
import { PlanUsageDialog } from "../../../src/renderer/components/plan-usage-dialog";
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

function open(sources: readonly PlanUsageSource[], read: Read) {
  const fixture = createRendererStoreFixture({
    client: { planUsage: { list: async () => sources, read } },
  });
  const view = render(
    <StoreProvider store={fixture.root}>
      <ProjectRail />
      <PlanUsageDialog />
    </StoreProvider>,
  );
  const user = userEvent.setup();
  const show = async () => {
    await user.click(screen.getByRole("button", { name: "Plan usage" }));
    return within(await screen.findByRole("dialog", { name: "Plan usage" }));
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
  await view.user.click(dialog.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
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

it("leaves out a provider without a plan", async () => {
  using view = open([claude], async () => ({ status: "none" }));
  const dialog = await view.show();
  expect(await dialog.findByText("No plan limits to show.")).toBeTruthy();
  expect(dialog.queryByText("Claude")).toBeNull();
});
