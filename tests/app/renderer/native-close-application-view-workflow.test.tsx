/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { Effect, Queue, Stream } from "effect";
import type { Schema } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import type { surfaceEventSchema } from "../../../src/contracts/application/cake-rpc-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { observeSurfaceEvents } from "../../../src/renderer/observers/surface-events";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";
import { observerClient, observerRuntime } from "./observers/observer-test-runtime";

vi.mock("../../../src/renderer/lib/platform", async (original) => ({
  ...(await original<typeof import("../../../src/renderer/lib/platform")>()),
  isMacPlatform: true,
}));

afterEach(cleanup);

type SetOpen = Client["electron"]["setFullscreenSurfaceOpen"];

function openAlpha(browserHost = false) {
  const setOpen = vi.fn<SetOpen>(async () => undefined);
  const app = renderAppShellNavigation(
    {
      electron: { setFullscreenSurfaceOpen: setOpen },
      planUsage: { list: async () => [] },
    },
    { history: ["beta", "alpha"], browserHost },
  );
  return { ...app, setOpen };
}

it.each(["usage", "settings", "automations"] as const)(
  "the native close button leaves %s for the conversation it covers",
  async (surface) => {
    const { root, setOpen } = openAlpha();
    const events = Effect.runSync(Queue.unbounded<Schema.Schema.Type<typeof surfaceEventSchema>>());
    const cancel = observeSurfaceEvents(
      observerRuntime(observerClient({ events: { surfaces: () => Stream.fromQueue(events) } })),
      root,
    );
    try {
      expect(setOpen).not.toHaveBeenCalled();
      act(() => {
        if (surface === "usage") root.navigationStore.showUsage();
        else if (surface === "settings") root.navigationStore.showSettings();
        else root.navigationStore.showAutomations();
      });
      expect(setOpen).toHaveBeenCalledExactlyOnceWith(expect.any(String), true);
      const surfaceId = setOpen.mock.calls[0]![0];
      act(
        () =>
          void Queue.offerUnsafe(events, { type: "fullscreen-surface-close-requested", surfaceId }),
      );
      await waitFor(() =>
        expect(root.appShellStore.activeConversation).toEqual({
          kind: "project-session",
          sessionId: "alpha",
        }),
      );
      expect(screen.queryByRole("button", { name: "Back to chat" })).toBeNull();
      expect(setOpen).toHaveBeenCalledTimes(2);
      expect(setOpen).toHaveBeenLastCalledWith(surfaceId, false);
    } finally {
      cancel();
    }
  },
);

it("keeps Escape in Settings as it was, and leaves a browser tab's close button alone", async () => {
  const desktop = openAlpha();
  act(() => desktop.root.navigationStore.showSettings());
  await desktop.user.keyboard("{Escape}");
  expect(desktop.root.appShellStore.surface).toBe("settings");
  cleanup();

  const browser = openAlpha(true);
  act(() => browser.root.navigationStore.showSettings());
  expect(browser.setOpen).not.toHaveBeenCalled();
});
