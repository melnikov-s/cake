/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { diskWriteLimits } from "../../../src/contracts/application/disk-writes";
import type { ResourceUse } from "../../../src/contracts/application/resource-use";
import type { Client } from "../../../src/renderer/client/Client";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { quietFreezes, quietNetwork } from "../helpers/resourceUseTestLayer";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

const at = new Date().toISOString();
const noWrites = { bytes: 0, systemBytes: null, countedBytes: 0, files: [] };
const quiet: ResourceUse = {
  memory: null,
  cpu: null,
  diskWrites: {
    countedSince: null,
    lastHour: noWrites,
    lastDay: noWrites,
    limits: diskWriteLimits,
    warning: null,
  },
  network: quietNetwork,
  helpers: { running: 1, abandoned: [], limits: { minutes: 5 }, warning: null },
  freezes: quietFreezes,
  incidents: [],
};
const troubled: ResourceUse = {
  ...quiet,
  network: {
    ...quietNetwork,
    countedSince: "2026-12-01T00:00:00.000Z",
    lastDay: {
      opened: { receivedBytes: 6_000_000_000, sentBytes: 20_000_000, connections: 1_400 },
      accepted: { receivedBytes: 1_000, sentBytes: 2_000_000, connections: 3 },
      background: { receivedBytes: 5_900_000_000, sentBytes: 10_000_000, connections: 1_300 },
    },
    warning: "Cake used 5.9 GB of network data while no agent worked.",
  },
  helpers: {
    running: 0,
    abandoned: [
      { part: "Speech", pid: 4242, startedAt: at, memoryBytes: 734_003_200, reason: "earlier-run" },
    ],
    limits: { minutes: 5 },
    warning: "A Speech helper that Cake started is still running.",
  },
  freezes: {
    watchingMain: true,
    lastHour: { count: 1, longestSeconds: 12 },
    lastDay: { count: 1, longestSeconds: 12 },
    recent: [
      {
        id: "freeze-1",
        at,
        where: "main",
        seconds: 12,
        code: ["execFileSync node:child_process:957:13", "sync out/main/index.js:10:4"],
        busy: false,
        ended: true,
      },
      { id: "freeze-2", at, where: "window", seconds: 7, code: [], busy: false, ended: true },
    ],
    limits: { seconds: 5 },
    warning: "Cake did not respond for 12 seconds.",
  },
  incidents: [
    {
      id: "incident-1",
      at,
      resource: "freezes",
      title: "Cake froze",
      message: "Cake did not respond for 12 seconds.",
    },
  ],
};

it("shows network amounts, leftover helpers and freezes, and never starts an investigation", async () => {
  const readResourceUse = vi
    .fn<Client["application"]["readResourceUse"]>()
    .mockResolvedValueOnce(troubled)
    .mockResolvedValueOnce({ ...quiet, helpers: null });
  const readResourceIncident = vi
    .fn<Client["application"]["readResourceIncident"]>()
    .mockResolvedValueOnce({ ...troubled.incidents[0]!, prompt: "Find the cause." });
  using fixture = createRendererStoreFixture({
    client: { application: { readResourceUse, readResourceIncident } },
  });
  fixture.root.settingsStore.selectPage("resources");
  render(
    <StoreProvider store={fixture.root}>
      <SettingsPage settings={fixture.root.settingsStore} />
    </StoreProvider>,
  );
  await fixture.root.settingsStore.resourceUse.load();
  const network = within(await screen.findByRole("region", { name: "Network" }));
  expect(
    network
      .getAllByRole("row")
      .slice(1)
      .map((row) => [...row.children].map((cell) => cell.textContent)),
  ).toEqual([
    ["Opened by Cake", "6 GB", "20 MB", "1,400"],
    ["Of that, while no agent worked and nobody used Cake", "5.9 GB", "10 MB", "1,300"],
    ["Phones, browsers and other desktops", "1 KB", "2 MB", "3"],
  ]);
  const helpers = within(screen.getByRole("region", { name: "Helper processes" }));
  expect(helpers.getByText("Speech, process 4242")).toBeDefined();
  expect(helpers.getByText("700 MB")).toBeDefined();
  expect(helpers.queryByRole("button", { name: /stop|end|quit/i })).toBeNull();
  const freezes = within(screen.getByRole("region", { name: "Freezes" }));
  // Cake's own place, rather than the Node function that it called.
  expect(freezes.getByText("sync out/main/index.js:10:4")).toBeDefined();
  expect(freezes.getByText(/Cake’s code was not running/)).toBeDefined();
  expect(freezes.getAllByText("1, longest 12 s")).toHaveLength(2);

  expect(readResourceIncident).not.toHaveBeenCalled();
  expect(fixture.root.newSessionStore.open).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "Investigate" }));
  await vi.waitFor(() => expect(fixture.root.newSessionStore.draft).toBe("Find the cause."));
  fixture.root.newSessionStore.close();

  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await vi.waitFor(() =>
    expect(screen.queryByRole("region", { name: "Helper processes" })).toBeNull(),
  );
  expect(freezes.queryByText(/sync out/)).toBeNull();
});
