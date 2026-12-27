/** @vitest-environment jsdom */
import { act, cleanup, screen, within } from "@testing-library/react";
import { Effect, Stream } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import {
  noSourceUpdate,
  type InterruptedWork,
  type SourceUpdateStatus,
} from "../../../src/contracts/application/source-update";
import { observe } from "../../../src/domain/application/sourceUpdates";
import { observeSourceUpdate } from "../../../src/renderer/observers/source-update";
import type { Runtime } from "../../../src/renderer/runtime";
import { ConnectionStore } from "../../../src/renderer/stores/ConnectionStore";
import { createStore, mount } from "r-state-tree";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";

afterEach(cleanup);

const available: SourceUpdateStatus = { status: "available", commits: 3 };
const failed: SourceUpdateStatus = {
  status: "failed",
  message: "The new version could not be built.",
  details: "Could not resolve ./missing",
};

function openApp() {
  const startSourceUpdate = vi.fn(async () => {});
  const app = renderAppShellNavigation({ application: { startSourceUpdate } });
  const show = (update: SourceUpdateStatus, work: Partial<InterruptedWork> = {}) =>
    act(() =>
      app.root.sourceUpdateStore.apply({ update, work: { ...noSourceUpdate.work, ...work } }),
    );
  return { ...app, show, startSourceUpdate };
}

it("shows nothing in a Cake that can't update itself", async () => {
  const [update] = await Effect.runPromise(
    Effect.flatMap(observe(1), (updates) =>
      updates.pipe(Stream.take(1), Stream.runCollect),
    ) as Effect.Effect<Array<typeof noSourceUpdate>>,
  );
  expect(update).toEqual(noSourceUpdate);
  const { show } = openApp();
  show(update!.update);
  expect(screen.queryByRole("button", { name: /update/i })).toBeNull();
});

it("starts at once when nothing would be interrupted, and then shows the progress", async () => {
  const { show, user, startSourceUpdate } = openApp();
  show(available);
  await user.click(screen.getByRole("button", { name: "Update Cake, 3 new commits" }));
  expect(startSourceUpdate).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  show({ status: "updating", step: "build", startedAt: Date.now() });
  await user.click(screen.getByRole("button", { name: "Updating Cake, building" }));
  const dialog = within(screen.getByRole("dialog", { name: "Updating Cake" }));
  expect(dialog.getByRole("status", { name: "Building in progress" })).toBeDefined();
  // A click on the progress starts nothing.
  expect(startSourceUpdate).toHaveBeenCalledOnce();
  show({ status: "none" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("says what the restart interrupts before it starts", async () => {
  const { show, user, startSourceUpdate } = openApp();
  show(available, { sessions: 2, backgroundCommands: 1 });
  const button = screen.getByRole("button", { name: "Update Cake, 3 new commits" });
  await user.click(button);
  const dialog = () => within(screen.getByRole("alertdialog", { name: "Update Cake?" }));
  expect(
    dialog().getByText(
      "The restart interrupts work in 2 sessions and stops background commands in 1 session.",
    ),
  ).toBeDefined();
  await user.click(dialog().getByRole("button", { name: "Cancel" }));
  expect(startSourceUpdate).not.toHaveBeenCalled();
  await user.click(button);
  await user.click(dialog().getByRole("button", { name: "Update" }));
  expect(startSourceUpdate).toHaveBeenCalledOnce();
});

it("announces a failure once, shows its reason and tries again", async () => {
  const { show, user, startSourceUpdate, root } = openApp();
  show(failed);
  show(failed, { sessions: 1 });
  expect(root.toastStore.toasts.map(({ message }) => message)).toEqual([failed.message]);
  await user.click(screen.getByRole("button", { name: "Update failed" }));
  const dialog = within(screen.getByRole("dialog", { name: "Cake could not be updated" }));
  expect(dialog.getByText("Could not resolve ./missing")).toBeDefined();
  await user.click(dialog.getByRole("button", { name: "Try again" }));
  expect(startSourceUpdate).toHaveBeenCalledOnce();
});

it("loads the page again only when another build answers", () => {
  const { root } = openApp();
  let send: (update: typeof noSourceUpdate & { buildId: string }) => void = () => {};
  const runtime = {
    observe: (_stream: unknown, next: typeof send) => {
      send = next;
      return () => {};
    },
  } as unknown as Runtime;
  const reload = vi.fn();
  observeSourceUpdate(runtime, root, reload);
  // The first build may already differ from the page's own, and must not reload it forever.
  act(() => send({ ...noSourceUpdate, buildId: "one" }));
  act(() => send({ ...noSourceUpdate, buildId: "one" }));
  expect(reload).not.toHaveBeenCalled();
  act(() => send({ ...noSourceUpdate, buildId: "two" }));
  expect(reload).toHaveBeenCalledOnce();
});

it("says that Cake is updating while the page has lost it", () => {
  const connection = mount(createStore(ConnectionStore, {}));
  connection.connectionChanged(true);
  connection.expectRestart(true);
  connection.connectionChanged(false);
  expect(connection.notice?.message).toBe("Updating Cake…");
  connection.connectionChanged(true);
  connection.connectionChanged(false);
  expect(connection.notice).toBeUndefined();
  connection[Symbol.dispose]();
});
