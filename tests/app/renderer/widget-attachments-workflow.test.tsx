/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import {
  defaultApplicationState,
  type ApplicationState as State,
} from "../../../src/contracts/application/application-data";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { WidgetSlot } from "../../../src/renderer/components/widget-slot";
import { WidgetSlotLayout } from "../../../src/renderer/components/widget-slot-layout";
import type { ReactNode } from "react";
import { WidgetPlacement } from "../../../src/renderer/components/widget-placement";
import { StoreProvider } from "r-state-tree/react";
import * as attachments from "../../../src/domain/widgets/widgetAttachments";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { widgetInstance } from "../helpers/widget-instance";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { artifactObserverWorkflowEvents } from "./artifact-observer-workflow-events";
import { ClientError, type Client } from "../../../src/renderer/client/Client";
import type { ArtifactState } from "../../../src/contracts/artifacts/artifact-state";

function renderSlots(children: ReactNode) {
  return render(<WidgetSlotLayout>{children}</WidgetSlotLayout>);
}

const widget = widgetInstance();
const token = "00000000-0000-4000-8000-000000000010";
afterEach(cleanup);
function request(frame: HTMLIFrameElement, type: string, value: unknown) {
  window.dispatchEvent(
    new MessageEvent("message", {
      source: frame.contentWindow,
      data: { source: "cake-inline-widget", token, type, value },
    }),
  );
}

async function setup() {
  let persisted = defaultApplicationState();
  let current: ArtifactState = {
    lineageId: widget.revision.lineageId,
    version: 1,
    value: { selected: "saved" },
  };
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      ApplicationState.layer.pipe(
        Layer.provide(
          Layer.succeed(ApplicationStorage, {
            load: () => Effect.succeed({ state: persisted, source: "current" as const }),
            save: (state) =>
              Effect.sync(() => {
                persisted = state;
              }),
          }),
        ),
      ),
      Layer.mock(ArtifactStorage, { read: () => Effect.succeed(widget.revision) }),
    ),
  );
  await runtime.runPromise(Effect.flatMap(ApplicationState, (owner) => owner.initialize()));
  let revision = 0;
  const publish = (state: State) =>
    fixture.root.widgetAttachmentStore.applyApplicationState(++revision, state);
  const stops: Array<ReturnType<typeof vi.fn>> = [];
  const events = vi.fn<Client["widgetUpdates"]["events"]>(() => {
    const stop = vi.fn();
    stops.push(stop);
    return stop;
  });
  const poll = vi.fn<Client["widgetUpdates"]["poll"]>(() => {
    const stop = vi.fn();
    stops.push(stop);
    return stop;
  });
  const open = vi.fn<Client["inlineWidgets"]["open"]>(async () => ({
    token,
    url: `cake-widget://document/${token}`,
  }));
  const reportWidgetError = vi.fn<Client["artifacts"]["reportWidgetError"]>(async () => undefined);
  const repairWidget = vi.fn<Client["artifacts"]["repairWidget"]>(async () => ({
    sessionId: "maker",
    title: "Planner",
  }));
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000001"),
  );
  const fixture = createRendererStoreFixture({
    client: {
      application: {
        attachWidget: async (input) => publish(await runtime.runPromise(attachments.attach(input))),
        detachWidget: async ({ id }) => publish(await runtime.runPromise(attachments.detach(id))),
        setWidgetAttachmentHidden: async ({ id, hidden }) =>
          publish(await runtime.runPromise(attachments.setHidden(id, hidden))),
      },
      artifacts: {
        reportWidgetError,
        repairWidget,
        detail: async () => widget.detail,
        readExact: async () => widget.revision,
        stateRead: async () => current,
        stateReplace: async (input) => {
          if (input.expectedVersion !== current.version) throw new Error("State conflict");
          current = { ...current, version: current.version + 1, value: input.value };
          return current;
        },
      },
      inlineWidgets: { open },
      widgetUpdates: { events, poll },
      sessionChats: { prompt },
    },
  });
  publish(
    await runtime.runPromise(
      attachments.attach({
        id: "shared",
        lineageId: widget.revision.lineageId,
        slot: "bottom",
        target: { kind: "global" },
      }),
    ),
  );
  return {
    fixture,
    runtime,
    prompt,
    open,
    reportWidgetError,
    repairWidget,
    stops,
    events,
    poll,
    persisted: () => persisted,
    current: () => current,
    async add(id: string, slot: "top" | "bottom") {
      publish(
        await runtime.runPromise(
          attachments.attach({
            id,
            lineageId: widget.revision.lineageId,
            slot,
            target: { kind: "global" },
          }),
        ),
      );
    },
    async [Symbol.asyncDispose]() {
      fixture[Symbol.dispose]();
      await runtime.dispose();
    },
  };
}

it("moves and remounts the same instance with saved state, and hiding releases every host subscription", async () => {
  await using f = await setup();
  const user = userEvent.setup();
  const session = { sessionId: "session-a", kind: "project-session" as const };
  const view = renderSlots(
    <StoreProvider store={f.fixture.root}>
      <WidgetPlacement>
        <div>
          {(["top", "bottom", "left", "right"] as const).map((slot) => (
            <WidgetSlot
              key={slot}
              slot={slot}
              session={session}
              store={f.fixture.root.widgetAttachmentStore}
              widgets={f.fixture.root.inlineWidgetStore}
            />
          ))}
        </div>
      </WidgetPlacement>
    </StoreProvider>,
  );
  await waitFor(() => expect(view.container.querySelectorAll("iframe")).toHaveLength(1));
  let frame = view.container.querySelector("iframe")!;
  act(() =>
    request(frame, "artifact-state-replace", {
      id: "save",
      expectedVersion: 1,
      value: { selected: "edited" },
    }),
  );
  await waitFor(() => expect(f.current().value).toEqual({ selected: "edited" }));
  const chat = view.container.querySelector("[data-widget-chat]")!;
  vi.spyOn(chat, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 1000,
    height: 800,
  } as DOMRect);
  act(() => screen.getByRole("button", { name: "Move Fixture widget" }).focus());
  await user.keyboard("{Enter}{ArrowLeft}{Enter}");
  await waitFor(() =>
    expect(view.container.querySelector('[data-widget-slot="left"] iframe')).not.toBeNull(),
  );
  expect(f.persisted().widgetAttachments[0]).toMatchObject({
    id: "shared",
    lineageId: widget.revision.lineageId,
    slot: "left",
  });
  frame = view.container.querySelector("iframe")!;
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  act(() => {
    request(frame, "artifact-state-read", { id: "restored" });
    request(frame, "widget-subscribe", {
      id: "event",
      subscriptionId: "event",
      kind: "event",
      topic: "session.transcript.changed",
      filter: { sessionId: session.sessionId },
    });
    request(frame, "widget-subscribe", {
      id: "poll",
      subscriptionId: "poll",
      kind: "poll",
      options: { key: "sessions", command: "sessions.list", input: {}, intervalMs: 1000 },
    });
  });
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "state-result",
        value: expect.objectContaining({
          state: expect.objectContaining({ value: { selected: "edited" } }),
        }),
      }),
      "*",
    ),
  );
  expect(f.events).toHaveBeenCalledTimes(1);
  expect(f.poll).toHaveBeenCalledWith(
    expect.objectContaining({ lineageId: widget.revision.lineageId }),
    expect.any(Function),
    expect.any(Function),
  );
  expect(f.poll.mock.calls[0]?.[0].sessionId).toBeUndefined();
  await user.click(screen.getByRole("button", { name: "Widget options for Fixture widget" }));
  await user.click(screen.getByRole("button", { name: "Hide" }));
  await waitFor(() => expect(view.container.querySelector("iframe")).toBeNull());
  expect(f.stops.every((stop) => stop.mock.calls.length === 1)).toBe(true);
  expect(f.persisted().widgetAttachments[0]?.hidden).toBe(true);
  await user.click(screen.getByRole("button", { name: "Show" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
  await user.click(screen.getByRole("button", { name: "Widget options for Fixture widget" }));
  await user.click(screen.getByRole("button", { name: "Close Fixture widget" }));
  await waitFor(() => expect(view.container.querySelector("iframe")).toBeNull());
  expect(f.current().value).toEqual({ selected: "edited" });
  view.unmount();
});

it("cancels keyboard placement and reorders in place without replacing the iframe", async () => {
  await using f = await setup();
  await f.add("second-view", "bottom");
  const user = userEvent.setup();
  const view = renderSlots(
    <StoreProvider store={f.fixture.root}>
      <WidgetPlacement>
        <div>
          <WidgetSlot
            slot="bottom"
            session={{ sessionId: "one", kind: "project-session" }}
            store={f.fixture.root.widgetAttachmentStore}
            widgets={f.fixture.root.inlineWidgetStore}
          />
        </div>
      </WidgetPlacement>
    </StoreProvider>,
  );
  const chat = view.container.querySelector("[data-widget-chat]")!;
  vi.spyOn(chat, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 1000,
    height: 800,
  } as DOMRect);
  const panel = view.container.querySelector('[data-widget-attachment="shared"]')!;
  await waitFor(() => expect(panel.querySelector("iframe")).not.toBeNull());
  const iframe = panel.querySelector("iframe");
  const before = f.persisted().widgetAttachments;
  const header = panel.querySelector<HTMLButtonElement>(
    'button[aria-label="Move Fixture widget"]',
  )!;
  act(() => header.focus());
  await user.keyboard("{Enter}{ArrowLeft}{Escape}");
  expect(f.persisted().widgetAttachments).toEqual(before);
  expect(document.querySelector("[data-widget-placement-overlay]")).toBeNull();
  await user.keyboard("{Enter}{PageDown}{Enter}");
  await waitFor(() =>
    expect(f.persisted().widgetAttachments.map((entry) => entry.id)).toEqual([
      "second-view",
      "shared",
    ]),
  );
  expect(panel.querySelector("iframe")).toBe(iframe);
  expect(iframe?.isConnected).toBe(true);
  view.unmount();
});

it("shares instance state while delivering different current sessions to each view", async () => {
  await using f = await setup();
  await f.add("second-view", "top");
  const view = renderSlots(
    <>
      <WidgetSlot
        slot="bottom"
        session={{ sessionId: "one", kind: "project-session" }}
        store={f.fixture.root.widgetAttachmentStore}
        widgets={f.fixture.root.inlineWidgetStore}
      />
      <WidgetSlot
        slot="top"
        session={{ sessionId: "two", kind: "project-chat" }}
        store={f.fixture.root.widgetAttachmentStore}
        widgets={f.fixture.root.inlineWidgetStore}
      />
    </>,
  );
  await using events = artifactObserverWorkflowEvents(f.fixture.root);
  await waitFor(() => expect(view.container.querySelectorAll("iframe")).toHaveLength(2));
  const [first, second] = [...view.container.querySelectorAll("iframe")];
  const a = vi.spyOn(first!.contentWindow!, "postMessage"),
    b = vi.spyOn(second!.contentWindow!, "postMessage");
  act(() => {
    request(first!, "ready", true);
    request(second!, "ready", true);
  });
  expect(a).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "context",
      value: expect.objectContaining({ session: { sessionId: "one", kind: "project-session" } }),
    }),
    "*",
  );
  expect(b).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "context",
      value: expect.objectContaining({ session: { sessionId: "two", kind: "project-chat" } }),
    }),
    "*",
  );
  act(() =>
    request(first!, "artifact-state-replace", {
      id: "save",
      expectedVersion: 1,
      value: { selected: "shared-edit" },
    }),
  );
  await waitFor(() => expect(f.current().version).toBe(2));
  await act(() =>
    events.emit({ type: "artifact-state-invalidated", lineageId: widget.revision.lineageId }),
  );
  await waitFor(() =>
    expect(b).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "state",
        value: expect.objectContaining({ value: { selected: "shared-edit" } }),
      }),
      "*",
    ),
  );
  view.unmount();
});

it("isolates a crash, keeps its errors for the chat that shows it and repairs there", async () => {
  await using f = await setup();
  const user = userEvent.setup();
  const view = renderSlots(
    <WidgetSlot
      slot="bottom"
      session={{ sessionId: "one", kind: "project-session" }}
      store={f.fixture.root.widgetAttachmentStore}
      widgets={f.fixture.root.inlineWidgetStore}
    />,
  );
  await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
  const frame = view.container.querySelector("iframe")!;
  const target = { sessionId: "one", lineageId: widget.revision.lineageId, revision: 1 };
  act(() => {
    request(frame, "widget-subscribe", {
      id: "event",
      subscriptionId: "event",
      kind: "event",
      topic: "session.changed",
      filter: {},
    });
    // A view that redraws can repeat what it survives without end.
    for (let index = 0; index < 20; index++)
      request(frame, "problem", { kind: "logged", text: `Error: row ${index}` });
    request(frame, "error", "ResizeObserver loop completed with undelivered notifications.");
    request(frame, "problem", { kind: "stopped", text: "Error: not for the widget to say" });
  });
  expect(view.container.querySelector("iframe")).toBe(frame);
  expect(f.reportWidgetError.mock.calls.map(([report]) => report)).toEqual(
    Array.from({ length: 5 }, (_, index) => ({
      ...target,
      kind: "logged",
      text: `Error: row ${index}`,
    })),
  );

  act(() => request(frame, "error", `Error: fixture crash\n at cake-widget://document/${token}:3`));
  await screen.findByText(/Error: fixture crash/);
  expect(view.container.querySelector("iframe")).toBeNull();
  expect(f.stops[0]).toHaveBeenCalledTimes(1);
  // The address of this opening is a key to its files.
  const text = "Error: fixture crash\n at cake-widget://document/widget:3";
  expect(f.reportWidgetError.mock.calls.slice(5)).toEqual([[{ ...target, kind: "stopped", text }]]);

  f.repairWidget.mockRejectedValueOnce(new Error("No chat can take it"));
  await user.click(screen.getByRole("button", { name: "Repair" }));
  await screen.findByText("No chat can take it");
  await user.click(screen.getByRole("button", { name: "Repair" }));
  expect((await screen.findByRole("status")).textContent).toBe("Repair request sent to “Planner”");
  expect(f.repairWidget.mock.lastCall).toEqual([{ ...target, text }]);
  expect(f.prompt).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Repair" })).toBeNull();
  // Another chat than the open one got it, so Cake offers the way there.
  expect(f.fixture.root.toastStore.toasts.at(-1)).toMatchObject({
    title: "Repair request sent to “Planner”",
    action: { label: "Open chat" },
  });

  // A lost connection says nothing about the widget.
  f.open.mockRejectedValueOnce(
    new ClientError("transport", "inlineWidgets.open", "Connection lost", ""),
  );
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Widget not loaded");
  expect(f.reportWidgetError).toHaveBeenCalledTimes(6);

  await user.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
  expect(f.current().value).toEqual({ selected: "saved" });
  view.unmount();
});
