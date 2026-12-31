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

type SurfaceEvent = Schema.Schema.Type<typeof surfaceEventSchema>;

function openAlpha() {
  const respondFlush = vi.fn<Client["windowState"]["respondFlush"]>(async () => undefined);
  const app = renderAppShellNavigation(
    { windowState: { respondFlush }, planUsage: { list: async () => [] } },
    { history: ["beta", "alpha"] },
  );
  const { root } = app;
  const events = Effect.runSync(Queue.unbounded<SurfaceEvent>());
  const cancel = observeSurfaceEvents(
    observerRuntime(observerClient({ events: { surfaces: () => Stream.fromQueue(events) } })),
    root,
  );
  return {
    ...app,
    show: {
      usage: () => root.navigationStore.showUsage(),
      settings: () => root.navigationStore.showSettings(),
      automations: () => root.navigationStore.showAutomations(),
    },
    async ask(requestId: string, closing: boolean) {
      act(
        () =>
          void Queue.offerUnsafe(events, {
            type: "window-state-flush-requested",
            requestId,
            closing,
          }),
      );
      await waitFor(() =>
        expect(respondFlush).toHaveBeenLastCalledWith(expect.objectContaining({ requestId })),
      );
      return respondFlush.mock.lastCall![0];
    },
    [Symbol.dispose]: cancel,
  };
}

it.each(["usage", "settings", "automations"] as const)(
  "closing the window leaves %s for the conversation it covers, and quitting does not",
  async (surface) => {
    using app = openAlpha();
    act(() => app.show[surface]());
    expect(await app.ask("quit", false)).toEqual({ requestId: "quit" });
    expect(app.root.appShellStore.surface).toBe(surface);

    expect(await app.ask("close view", true)).toEqual({ requestId: "close view", leftView: true });
    await waitFor(() =>
      expect(app.root.appShellStore.activeConversation).toEqual({
        kind: "project-session",
        sessionId: "alpha",
      }),
    );
    expect(screen.queryByRole("button", { name: "Back to chat" })).toBeNull();

    expect(await app.ask("close window", true)).toEqual({ requestId: "close window" });
  },
);
