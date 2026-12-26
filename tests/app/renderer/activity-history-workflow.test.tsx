/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ActivityEntry } from "../../../src/contracts/application/activity-history";
import type { Client } from "../../../src/renderer/client/Client";
import { ActivityHistoryDialog } from "../../../src/renderer/components/activity-history-dialog";
import { installHistoryEdges } from "./history-edges";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const event = (id: string, change: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id,
  kind: "merge",
  title: `Merge ${id}`,
  at: "2026-12-01T09:00:00.000Z",
  ...change,
});

afterEach(cleanup);

it("reads older events near the end of the list and retries a failed page", async () => {
  const edges = installHistoryEdges();
  const next = { at: "2026-12-01T09:00:00.000Z", id: "first" };
  const listActivity = vi
    .fn<Client["application"]["listActivity"]>()
    .mockResolvedValueOnce({
      entries: [event("first", { tone: "error", outcome: "Failed" })],
      next,
    })
    .mockRejectedValueOnce(new Error("History is busy"))
    .mockResolvedValueOnce({ entries: [event("second", { tone: "warning" })] });
  using fixture = createRendererStoreFixture({ client: { application: { listActivity } } });
  fixture.root.activityHistoryStore.open();
  const view = render(
    <StoreProvider store={fixture.root}>
      <ActivityHistoryDialog />
    </StoreProvider>,
  );
  const user = userEvent.setup();
  try {
    // The outcome already says that it failed.
    expect((await screen.findByText("Merge first")).parentElement?.textContent).toBe(
      "Merge firstFailed",
    );
    await edges.reach("earlier");
    expect(screen.getByRole("alert").textContent).toBe("History is busy");
    expect(screen.getByText("Merge first")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Retry loading older events" }));
    expect((await screen.findByText("Merge second")).parentElement?.textContent).toBe(
      "Merge secondWarning",
    );
    expect(listActivity.mock.calls.map(([query]) => query.before)).toEqual([undefined, next, next]);
    expect(document.querySelector('[data-slot="history-edge"]')).toBeNull();
  } finally {
    view.unmount();
  }
});
