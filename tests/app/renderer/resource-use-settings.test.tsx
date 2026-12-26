/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResourceUse } from "../../../src/contracts/application/resource-use";
import { diskWriteLimits } from "../../../src/contracts/application/disk-writes";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import type { Client } from "../../../src/renderer/client/Client";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

const use = (warning: string | null): ResourceUse => ({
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
