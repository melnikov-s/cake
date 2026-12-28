/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResourceUse } from "../../../src/contracts/application/resource-use";
import { diskWriteLimits } from "../../../src/contracts/application/disk-writes";
import { cpuLimits, memoryLimits } from "../../../src/contracts/application/process-use";
import { resourceAlertsText } from "../../../src/contracts/application/resource-use";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import type { Client } from "../../../src/renderer/client/Client";
import { quietFreezes, quietNetwork } from "../helpers/resourceUseTestLayer";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

const levels = (now: number) => ({
  now,
  lastHour: { average: now / 2, peak: now * 2 },
  lastDay: { average: now / 4, peak: now * 3 },
});
const MB = 1_024 * 1_024;
const countedSince = "2026-12-01T00:00:00.000Z";
const incident = {
  id: "incident-1",
  at: countedSince,
  resource: "memory",
  title: "Cake is using a lot of memory",
  message: "Cake itself has used more than 3.00 GB of memory for 15 minutes.",
} as const;

const processUse: Pick<ResourceUse, "memory" | "cpu" | "incidents"> = {
  memory: {
    measure: "footprint",
    countedSince,
    total: levels(1_200 * MB),
    parts: [
      { part: "Windows", ...levels(700 * MB) },
      { part: "Main process", ...levels(500 * MB) },
    ],
    widgets: levels(90 * MB),
    limits: memoryLimits,
    warning: null,
  },
  cpu: {
    cores: 10,
    countedSince,
    total: levels(4),
    parts: [{ part: "Windows", ...levels(4) }],
    widgets: null,
    limits: cpuLimits,
    warning: "Cake itself kept the processor busy for 15 minutes.",
  },
  incidents: [incident],
};

const use = (warning: string | null): ResourceUse => ({
  memory: null,
  cpu: null,
  incidents: [],
  network: quietNetwork,
  helpers: null,
  freezes: quietFreezes,
  diskWrites: {
    countedSince: "2026-12-01T00:00:00.000Z",
    lastHour: { bytes: 2_000_000, systemBytes: null, countedBytes: 2_000_000, files: [] },
    lastDay: {
      bytes: 9_000_000_000,
      systemBytes: 9_000_000_000,
      countedBytes: 8_000_000_000,
      files: [{ file: "Cake/window-state.json", bytes: 8_000_000_000, writes: 1_200 }],
    },
    limits: diskWriteLimits,
    warning,
  },
});

it("shows recent writes, their files, what no file explains, and the current warning", async () => {
  const readResourceUse = vi
    .fn<Client["application"]["readResourceUse"]>()
    .mockResolvedValueOnce(use("Cake wrote 9 GB to disk in the last 24 hours."))
    .mockRejectedValueOnce(new Error("Backend is busy"))
    .mockResolvedValueOnce(use(null));
  using fixture = createRendererStoreFixture({ client: { application: { readResourceUse } } });
  fixture.root.settingsStore.selectPage("resources");
  render(
    <StoreProvider store={fixture.root}>
      <SettingsPage settings={fixture.root.settingsStore} />
    </StoreProvider>,
  );
  const user = userEvent.setup();
  await fixture.root.settingsStore.resourceUse.load();
  const section = within(await screen.findByRole("region", { name: "Disk writes" }));
  expect(section.getByText("Last 24 hours")).toBeDefined();
  const rows = section.getAllByRole("row").map((row) => row.textContent);
  expect(rows).toEqual([
    "Cake/window-state.json1,200 writes8 GB",
    "Databases, transcripts and everything else1 GB",
  ]);
  expect(section.getByText("Cake wrote 9 GB to disk in the last 24 hours.")).toBeDefined();

  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText("Backend is busy")).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await vi.waitFor(() => expect(screen.queryByText(/Cake wrote 9 GB/)).toBeNull());
  expect(screen.queryByText("Backend is busy")).toBeNull();
});

it("shows Cake's memory and CPU by part, with widgets apart, and leaves out what is unknown", async () => {
  const readResourceUse = vi
    .fn<Client["application"]["readResourceUse"]>()
    .mockResolvedValueOnce({ ...use(null), ...processUse })
    .mockResolvedValueOnce(use(null));
  using fixture = createRendererStoreFixture({ client: { application: { readResourceUse } } });
  fixture.root.settingsStore.selectPage("resources");
  render(
    <StoreProvider store={fixture.root}>
      <SettingsPage settings={fixture.root.settingsStore} />
    </StoreProvider>,
  );
  await fixture.root.settingsStore.resourceUse.load();
  const memory = within(await screen.findByRole("region", { name: "Memory" }));
  const cells = (row: HTMLElement) => [...row.children].map((cell) => cell.textContent);
  expect(memory.getAllByRole("row").slice(2).map(cells)).toEqual([
    ["Cake", "1.17 GB", "600 MB", "2.34 GB", "300 MB", "3.52 GB"],
    ["Windows", "700 MB", "350 MB", "1.37 GB", "175 MB", "2.05 GB"],
    ["Main process", "500 MB", "250 MB", "0.98 GB", "125 MB", "1.46 GB"],
    ["Widgets, not included above", "90 MB", "45 MB", "180 MB", "23 MB", "270 MB"],
  ]);
  const cpu = within(screen.getByRole("region", { name: "CPU" }));
  expect(cells(cpu.getAllByRole("row")[2]!)).toEqual(["Cake", "4%", "2%", "8%", "1%", "12%"]);
  expect(cpu.getByText(/kept the processor busy/)).toBeDefined();
  expect(cpu.queryByText(/Widgets/)).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await vi.waitFor(() => expect(screen.queryByRole("region", { name: "Memory" })).toBeNull());
  expect(screen.queryByRole("region", { name: "CPU" })).toBeNull();
  expect(screen.getByRole("region", { name: "Disk writes" })).toBeDefined();
});

it("turns alerts off, and opens a draft from a recorded problem without sending it", async () => {
  const setResourceAlerts = vi.fn<Client["workspaces"]["setResourceAlerts"]>(async () => {
    throw new Error("Disk is full");
  });
  const readResourceIncident = vi
    .fn<Client["application"]["readResourceIncident"]>()
    .mockResolvedValueOnce({ ...incident, prompt: "Find the cause. Evidence: 42" })
    .mockRejectedValueOnce(new Error("This problem is no longer recorded."));
  using fixture = createRendererStoreFixture({
    client: {
      application: {
        readResourceUse: async () => ({ ...use(null), ...processUse }),
        readResourceIncident,
      },
      workspaces: { setResourceAlerts },
    },
  });
  fixture.root.settingsStore.selectPage("resources");
  render(
    <StoreProvider store={fixture.root}>
      <SettingsPage settings={fixture.root.settingsStore} />
    </StoreProvider>,
  );
  const user = userEvent.setup();
  await fixture.root.settingsStore.resourceUse.load();
  await user.click(screen.getByRole("switch", { name: resourceAlertsText.label }));
  expect(setResourceAlerts).toHaveBeenCalledWith(false, expect.anything());
  expect(fixture.root.toastStore.toasts.at(-1)).toMatchObject({ message: "Disk is full" });

  await user.click(await screen.findByRole("button", { name: "Investigate" }));
  await vi.waitFor(() => expect(fixture.root.newSessionStore.open).toBe(true));
  expect(readResourceIncident).toHaveBeenCalledWith({ id: incident.id }, expect.anything());
  expect(fixture.root.newSessionStore.draft).toBe("Find the cause. Evidence: 42");
  fixture.root.newSessionStore.close();
  expect(fixture.root.newSessionStore.draft).toBeUndefined();

  await user.click(screen.getByRole("button", { name: "Investigate" }));
  await vi.waitFor(() =>
    expect(fixture.root.toastStore.toasts.at(-1)?.message).toContain("no longer recorded"),
  );
  expect(fixture.root.newSessionStore.open).toBe(false);
});
