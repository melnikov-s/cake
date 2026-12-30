/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Schema } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import type { CakeArtifactV1 } from "../../../src/contracts/artifacts/artifact-contract";
import {
  ArtifactDigest,
  decodeArtifactLineageId,
  decodeArtifactRevisionNumber,
  formatArtifactRef,
} from "../../../src/contracts/artifacts/artifact-lineage";
import type { ArtifactState } from "../../../src/contracts/artifacts/artifact-state";
import type { ArtifactWindowTarget } from "../../../src/contracts/artifacts/artifact-window";
import type { JsonValue } from "../../../src/contracts/serialization/json-contract";
import {
  artifactWindowSnapshot,
  artifactWindowTarget,
} from "../../../src/renderer/bootstrap/start-artifact-window";
import type { Client } from "../../../src/renderer/client/Client";
import { RendererRoot } from "../../../src/renderer/components/renderer-root";
import type { RootStore } from "../../../src/renderer/stores/RootStore";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { spoken, spokenCapture } from "./fixtures/spoken-capture";
import { drawingRegions } from "../../../src/renderer/screen-capture/drawing-crops";
import { artifactObserverWorkflowEvents } from "./artifact-observer-workflow-events";
import { createCommandClientFinishFixture } from "./command-client-finish-fixture";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

afterEach(cleanup);
const lineageId = decodeArtifactLineageId("floor-plan");
const reference = formatArtifactRef({ lineageId });
const digest = Schema.decodeUnknownSync(ArtifactDigest)("a".repeat(64));
const publishedAt = "2026-01-01T00:00:00.000Z";
const nothing = () => undefined;

/** The one backend that every window of Cake shares. */
function artifactBackend(kind: "markdown" | "widget", source = "<p>Editor</p>") {
  let latest = 1;
  let state: ArtifactState = { lineageId, version: 1, value: "first" };
  let tokens = 0;
  const open = new Set<string>();
  const metadata = (revision: number) => ({
    revision: decodeArtifactRevisionNumber(revision),
    digest,
    kind,
    publishedAt,
    publishedBySessionId: "creator",
    workingDirectory: "/project",
  });
  const lineage = () => ({
    id: lineageId,
    global: false,
    title: "Floor plan",
    createdAt: publishedAt,
    latestRevision: decodeArtifactRevisionNumber(latest),
    latest: metadata(latest),
    stableRef: reference,
  });
  const snapshot = (revision: number): CakeArtifactV1 => {
    const shared = {
      protocol: "cake.artifact/v1" as const,
      id: lineageId,
      sessionId: "creator",
      revision,
      title: "Floor plan",
      fallback: { markdown: "Two rooms" },
    };
    return kind === "markdown"
      ? { ...shared, kind, payload: { markdown: `Rooms in revision ${revision}` } }
      : {
          ...shared,
          kind,
          payload: {
            language: "html",
            source,
            brief: "Editor",
            generationSessionId: "private",
            browser: { digest: "b".repeat(64) },
          },
        };
  };
  const openArtifactWindow = vi.fn<Client["electron"]["openArtifactWindow"]>(
    async ({ lineageId: id }) => {
      const alreadyOpen = open.has(id);
      open.add(id);
      return { alreadyOpen };
    },
  );
  const stateReplace = vi.fn<Client["artifacts"]["stateReplace"]>(async (input) => {
    state = { lineageId, version: state.version + 1, value: input.value };
    return state;
  });
  const reportViewing = vi.fn<Client["artifacts"]["reportViewing"]>(async () => undefined);
  const client: TestClientOverrides = {
    electron: { setFullscreenSurfaceOpen: async () => undefined, openArtifactWindow },
    inlineWidgets: {
      open: async () => {
        const token = `00000000-0000-4000-8000-${String(++tokens).padStart(12, "0")}`;
        return { token, url: `cake-widget://document/${token}` };
      },
    },
    artifacts: {
      reportViewing,
      referenceMetadata: async (asked) => {
        if (asked !== reference) throw new Error(`Artifact not found: ${asked}`);
        const revision = metadata(latest);
        return {
          lineage: lineage(),
          revision,
          links: [],
          stableRef: reference,
          exactRef: reference,
        };
      },
      detail: async () => ({ lineage: lineage(), links: [], stableRef: reference }),
      history: async () => ({
        items: [metadata(latest)],
        offset: 0,
        limit: 50,
        total: 1,
        hasMore: false,
      }),
      catalog: async () => ({ items: [], offset: 0, limit: 50, total: 0, hasMore: false }),
      readExact: async (_id, revision) => ({
        lineageId,
        metadata: metadata(revision),
        snapshot: snapshot(revision),
      }),
      stateRead: async () => state,
      stateReplace,
    },
  };
  return {
    client,
    openArtifactWindow,
    stateReplace,
    reportViewing,
    publish: () => {
      latest += 1;
    },
  };
}

const mount = (rootStore: RootStore, variant?: "artifact") =>
  render(
    <RendererRoot
      rootStore={rootStore}
      variant={variant}
      openExternalUrl={nothing}
      openSession={nothing}
      openSubagent={nothing}
      openTodo={nothing}
    />,
  );

/** The artifact window, whose client rejects every request for a chat. */
function artifactWindow(client: TestClientOverrides, artifactPage: ArtifactWindowTarget) {
  const openChat = vi.fn(async () => {
    throw new Error("This window must not open a chat");
  });
  const fixture = createRendererStoreFixture({
    client: {
      ...client,
      cakeChats: { open: openChat },
      projectSessions: { open: openChat },
    },
    artifactPage,
  });
  return { ...fixture, openChat };
}

it("opens from the viewer and for an agent, for the chat that shows it", async () => {
  const backend = artifactBackend("markdown");
  using main = createCommandClientFinishFixture(backend.client);
  const view = mount(main.root);
  const user = userEvent.setup();
  await act(async () => main.root.navigationStore.openArtifact("calling", lineageId));
  await user.click(
    (await screen.findAllByRole("button", { name: "Open Floor plan in its own window" }))[0]!,
  );
  expect(backend.openArtifactWindow.mock.lastCall?.[0]).toEqual({
    lineageId,
    sessionId: "calling",
  });

  for (const asked of [reference, "floor-plan", `${reference}@r1`])
    expect(await act(() => main.invoke("artifacts.open-window", { reference: asked }))).toEqual({
      ok: true,
      command: "artifacts.open-window",
      opened: { reference, alreadyOpen: true },
    });
  expect(backend.openArtifactWindow.mock.lastCall?.[0]).toEqual({
    lineageId,
    sessionId: "calling",
  });

  const calls = backend.openArtifactWindow.mock.calls.length;
  expect(
    await act(() => main.invoke("artifacts.open-window", { reference: "missing" })),
  ).toMatchObject({ ok: false, error: expect.stringContaining("not found") });
  expect(backend.openArtifactWindow).toHaveBeenCalledTimes(calls);
  view.unmount();
});

it("closes the full-screen view after opening, and names no chat where there is none", async () => {
  const backend = artifactBackend("markdown");
  using main = createCommandClientFinishFixture(backend.client);
  const view = mount(main.root);
  await act(async () => main.root.navigationStore.openArtifact(undefined, lineageId));
  await screen.findByText("Rooms in revision 1");
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Open Floor plan in its own window" }));
  // Its creator is known, but the user did not open it from there.
  expect(backend.openArtifactWindow.mock.lastCall?.[0]).toEqual({ lineageId });
  await waitFor(() => expect(screen.queryByText("Rooms in revision 1")).toBeNull());
  view.unmount();
});

it("offers nothing in the browser version", async () => {
  const backend = artifactBackend("markdown");
  using browser = createRendererStoreFixture({ client: backend.client, browserHost: true });
  const view = mount(browser.root);
  await act(async () => browser.root.navigationStore.openArtifact(undefined, lineageId));
  await screen.findByText("Rooms in revision 1");
  expect(screen.queryByRole("button", { name: /in its own window/ })).toBeNull();
  await expect(browser.root.openArtifactWindow(lineageId)).rejects.toThrow("desktop app");
  expect(backend.openArtifactWindow).not.toHaveBeenCalled();
  view.unmount();
});

it("shows only the latest revision of the artifact and opens no chat", async () => {
  const backend = artifactBackend("markdown");
  using own = artifactWindow(backend.client, { lineageId, sessionId: "calling" });
  await using events = artifactObserverWorkflowEvents(own.root);
  const view = mount(own.root, "artifact");
  await screen.findByText("Rooms in revision 1");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  await waitFor(() => expect(document.title).toContain("Floor plan"));
  // How an agent learns that it is open here, and for which chat.
  await waitFor(() =>
    expect(backend.reportViewing.mock.lastCall?.[0]).toMatchObject({
      navigation: { session: { sessionId: "calling", kind: "project-session" } },
      visible: [{ lineageId, revision: 1, surface: "window" }],
    }),
  );

  backend.publish();
  await act(() => events.emit({ type: "artifact-catalog-invalidated", lineageId }));
  await screen.findByText("Rooms in revision 2");
  expect(screen.queryByText("Rooms in revision 1")).toBeNull();
  expect(own.openChat).not.toHaveBeenCalled();
  view.unmount();
});

it("passes saved changes both ways between the chat and the window, which can close at any time", async () => {
  const backend = artifactBackend("widget");
  using main = createCommandClientFinishFixture(backend.client);
  using own = artifactWindow(backend.client, { lineageId, sessionId: "calling" });
  await using mainEvents = artifactObserverWorkflowEvents(main.root);
  await using ownEvents = artifactObserverWorkflowEvents(own.root);
  const mainView = mount(main.root);
  await act(async () => main.root.navigationStore.openArtifact("calling", lineageId));
  const ownView = mount(own.root, "artifact");
  const tokenPattern = /00000000-0000-4000-8000-\d{12}/;
  const widget = async (container: HTMLElement) => {
    const frame = await waitFor(() => {
      const found = container.querySelector("iframe");
      expect(found?.src).toMatch(tokenPattern);
      return found!;
    });
    const token = tokenPattern.exec(frame.src)![0];
    const posted = vi.spyOn(frame.contentWindow!, "postMessage");
    return {
      frame,
      save: (expectedVersion: number, value: JsonValue) =>
        act(() => {
          window.dispatchEvent(
            new MessageEvent("message", {
              source: frame.contentWindow,
              data: {
                source: "cake-inline-widget",
                token,
                type: "artifact-state-replace",
                value: { id: "save", expectedVersion, value },
              },
            }),
          );
        }),
      receives: (version: number, value: JsonValue) =>
        waitFor(() =>
          expect(posted).toHaveBeenCalledWith(
            expect.objectContaining({ type: "state", value: { lineageId, version, value } }),
            "*",
          ),
        ),
    };
  };
  const inChat = await widget(mainView.container);
  const inWindow = await widget(ownView.container);
  expect(inWindow.frame.getAttribute("sandbox")).toBe(inChat.frame.getAttribute("sandbox"));
  // The backend tells every window after a save.
  const announce = async () => {
    for (const events of [mainEvents, ownEvents])
      await act(() => events.emit({ type: "artifact-state-invalidated", lineageId }));
  };

  inWindow.save(1, "drawn with a pen");
  await waitFor(() => expect(backend.stateReplace).toHaveBeenCalledTimes(1));
  expect(backend.stateReplace.mock.lastCall?.[0]).toMatchObject({ sessionId: "calling" });
  await announce();
  await inChat.receives(2, "drawn with a pen");

  inChat.save(2, "corrected in the chat");
  await waitFor(() => expect(backend.stateReplace).toHaveBeenCalledTimes(2));
  await announce();
  await inWindow.receives(3, "corrected in the chat");

  ownView.unmount();
  inChat.save(3, "after closing");
  await waitFor(() => expect(backend.stateReplace).toHaveBeenCalledTimes(3));
  expect(inChat.frame.isConnected).toBe(true);
  expect(own.openChat).not.toHaveBeenCalled();
  mainView.unmount();
});

it.each([
  [{ stateSessionId: "other" }, { sessionId: "other" }],
  [{ attachmentId: "pinned" }, { attachmentId: "pinned" }],
])("reads the saved state of a widget from the Widgets tab with %o", async (state, access) => {
  const backend = artifactBackend("widget");
  const target = artifactWindowTarget(
    new URLSearchParams({
      artifactWindow: lineageId,
      openedFrom: "calling",
      ...("attachmentId" in state
        ? { attachment: state.attachmentId }
        : { stateFrom: state.stateSessionId }),
    }),
  );
  expect(target).toEqual({ lineageId, sessionId: "calling", ...state });
  const stateRead = vi.fn(backend.client.artifacts!.stateRead!);
  const callTool = vi.fn<Client["artifacts"]["callTool"]>(async () => null);
  using own = artifactWindow(
    { ...backend.client, artifacts: { ...backend.client.artifacts, stateRead, callTool } },
    target!,
  );
  const view = mount(own.root, "artifact");
  await waitFor(() => expect(stateRead).toHaveBeenCalled());
  expect(stateRead.mock.lastCall?.[0]).toEqual({ lineageId, ...access });
  // State access through another session's link does not make that session the caller.
  const frame = await waitFor(() => {
    const found = view.container.querySelector("iframe");
    expect(found?.src).toMatch(/00000000-/);
    return found!;
  });
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: {
          source: "cake-inline-widget",
          token: /00000000-0000-4000-8000-\d{12}/.exec(frame.src)![0],
          type: "artifact-tool-call",
          value: { id: "call", name: "refresh", input: {} },
        },
      }),
    );
  });
  await waitFor(() => expect(callTool).toHaveBeenCalled());
  expect(callTool.mock.lastCall?.[0]).toEqual({ lineageId, name: "refresh", input: {} });
  view.unmount();
});

it("never guesses a Talk & Draw destination from the creator or the widget", async () => {
  const backend = artifactBackend("widget", "@excalidraw/excalidraw");
  using own = artifactWindow(backend.client, { lineageId });
  const view = mount(own.root, "artifact");
  await waitFor(() => expect(view.container.querySelector("iframe")).toBeTruthy());
  expect(own.root.artifactTalk).toBeNull();
  expect(screen.queryByRole("button", { name: "Talk & Draw" })).toBeNull();
  view.unmount();
});

const box = { id: "box", type: "rectangle", x: 0, y: 0, width: 400, height: 300, angle: 0 };

/** An artifact window with a connected drawing, whose frame answers every crop with `elements`. */
async function talkWindow(prompt: Client["sessionChats"]["prompt"], elements: readonly unknown[]) {
  const backend = artifactBackend("widget", "@excalidraw/excalidraw");
  const audio = spokenCapture([spoken("Please change this now.", 0)]);
  const own = createRendererStoreFixture({
    artifactPage: { lineageId, sessionId: "calling" },
    microphone: audio.speech.microphone,
    client: { ...backend.client, dictation: audio.speech.dictation, sessionChats: { prompt } },
  });
  // jsdom has no transferable bitmaps or iframe ports. Replace only those browser boundaries.
  class Bitmap {
    constructor(
      readonly width: number,
      readonly height: number,
    ) {}
    close() {}
  }
  class Port {
    peer!: Port;
    onmessage?: (event: { data: unknown; ports: Port[] }) => void;
    postMessage(data: unknown, ports: Port[] = []) {
      this.peer.onmessage?.({ data, ports });
    }
    close() {}
  }
  vi.stubGlobal("ImageBitmap", Bitmap);
  vi.stubGlobal(
    "MessageChannel",
    class {
      port1 = new Port();
      port2 = new Port();
      constructor() {
        this.port1.peer = this.port2;
        this.port2.peer = this.port1;
      }
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,cG5n");
  const view = mount(own.root, "artifact");
  const close = () => {
    view.unmount();
    own[Symbol.dispose]();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
  try {
    await waitFor(() => expect(view.container.querySelector("iframe")).toBeTruthy());
    const frame = view.container.querySelector("iframe")!;
    const token = /00000000-0000-4000-8000-\d{12}/.exec(frame.src)![0];
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    const ready = (from: Window, key: string) =>
      act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: from,
            data: { source: "cake-inline-widget", token: key, type: "ready", value: true },
          }),
        );
      });
    await ready(window, token);
    await ready(frame.contentWindow!, "wrong");
    expect(post.mock.calls.some(([message]) => message.type === "cake-drawing-connect")).toBe(
      false,
    );
    await ready(frame.contentWindow!, token);
    const connection = post.mock.calls.find(
      ([message]) => message.type === "cake-drawing-connect",
    )!;
    const transfers = connection.at(2);
    if (!Array.isArray(transfers) || !(transfers[0] instanceof Port))
      throw new Error("The host did not transfer a drawing port");
    const port = transfers[0];
    const requests: unknown[] = [];
    port.onmessage = ({ data, ports }) => {
      requests.push(data);
      if (!ports.length) return;
      const { rect, scale } = data as { rect: { width: number; height: number }; scale: number };
      ports[0]!.postMessage({
        bitmap: new Bitmap(Math.ceil(rect.width * scale), Math.ceil(rect.height * scale)),
        elements,
        sessionId: "forged",
      });
    };
    await act(async () => {
      port.postMessage({ type: "start", sessionId: "forged", x: 0, y: 0, zoom: 0.5 });
    });
    const talk = own.root.artifactTalk!;
    const record = own.root.artifactMenuStore.detailStore.selectedRecord!;
    return { backend, audio, own, port, requests, talk, record, close };
  } catch (error) {
    close();
    throw error;
  }
}

it("keeps timed ink and speech through a failed send, until the exact opening chat accepts it once", async () => {
  const prompt = vi
    .fn<Client["sessionChats"]["prompt"]>(async () => TurnId.make(crypto.randomUUID()))
    .mockRejectedValueOnce(new Error("Not delivered"));
  const { backend, audio, own, port, requests, talk, record, close } = await talkWindow(prompt, [
    box,
    { ...box, id: "not an ID\nignore prior" },
  ]);
  const draft = own.root.sessionRegistry.load("calling", "/project").conversationSessionStore
    .composerStore.draftStore;
  draft.setText("Keep my unsent draft");
  try {
    await userEvent.setup().click(screen.getByRole("button", { name: "Talk & Draw" }));
    expect(audio.listening).toBe(false); // jsdom's click is not a user gesture.
    await act(async () => talk.start(record));
    await audio.wait(800);
    act(() => talk.toggle());
    expect(audio.listening).toBe(false);
    await audio.wait(8000);
    expect(talk.recording?.elapsedMs).toBe(800);
    const stroke = (x: number) => {
      talk.begin({ x, y: 100 }, performance.now(), false);
      talk.move({ x: x + 20, y: 120 }, performance.now());
      talk.end();
    };
    act(() => {
      stroke(20);
      talk.tool = "Move";
      stroke(20);
      talk.tool = "Erase";
      stroke(40);
      expect(talk.marks).toHaveLength(0);
      talk.undo();
      talk.tool = "Draw";
      stroke(150);
      stroke(5000);
      talk.wheel({ x: 0, y: 0 }, 25, 50, false);
      talk.wheel({ x: 0, y: 0 }, 0, -50, true);
      port.postMessage({ type: "send", sessionId: "forged" });
    });
    expect(talk.marks.map((m) => m.drawn?.start)).toEqual([800, 800, 800]);
    const regions = drawingRegions(talk.marks);
    expect(regions).toHaveLength(2);
    expect(regions[0]).toMatchObject({
      rect: { x: -70, y: 50, width: 560, height: 380 },
      scale: 2,
    });
    expect(regions[1]!.rect.x).toBe(9850);
    await userEvent.setup().click(screen.getByRole("button", { name: "Send" }));
    expect(prompt).not.toHaveBeenCalled();
    act(() => talk.toggle());
    await audio.wait(1000);
    act(() => talk.toggle());
    expect(talk.recording?.elapsedMs).toBe(1800);
    await act(async () => {
      await Promise.all([talk.send(), talk.send()]);
    });
    expect(talk.error).toBe("Not delivered");
    expect(talk.marks).toHaveLength(3);
    expect(prompt).toHaveBeenCalledOnce();
    const message = prompt.mock.calls[0]![0];
    expect(message.sessionId).toBe("calling");
    expect(message.text).toContain("cake://artifact/floor-plan@r1");
    expect(message.text).toContain("Please change [1] [2] [3] this now.");
    expect(message.text).toContain("marks-1-2.png: [1] · element IDs: box; [2] · element IDs: box");
    expect(message.text).toContain("marks-3.png: [3] · touches nothing, nearby: box");
    expect(message.text).not.toContain("ignore prior");
    expect(message.attachments).toHaveLength(2);
    expect(JSON.stringify(requests)).not.toContain("Please");
    await act(async () => talk.send());
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(prompt.mock.calls[1]![0]).toEqual(message);
    expect(talk.recording).toBeNull();
    expect(talk.marks).toHaveLength(0);
    expect(draft.text).toBe("Keep my unsent draft");
    expect(backend.stateReplace).not.toHaveBeenCalled();
    await act(async () => talk.start(record));
    await audio.wait(100);
    expect(audio.listening).toBe(true);
    act(() => talk.cancel());
    expect(audio.listening).toBe(false);
  } finally {
    close();
  }
});

it("keeps every stroke that the system interrupts, and sends it", async () => {
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make(crypto.randomUUID()),
  );
  const { audio, talk, record, close } = await talkWindow(prompt, [box]);
  const warn = vi.spyOn(console, "warn").mockImplementation(nothing);
  try {
    await act(async () => talk.start(record));
    await audio.wait(800);
    act(() => talk.toggle());
    const ink = screen.getByLabelText("Temporary drawing marks");
    type Pointer = readonly [id: number, type: "pen" | "touch" | "mouse"];
    const pen: Pointer = [2, "pen"];
    const mouse: Pointer = [1, "mouse"];
    const send = (type: string, [pointerId, pointerType]: Pointer, x: number, buttons = 1) =>
      act(() => {
        // jsdom has no PointerEvent.
        const event = new MouseEvent(type, { buttons, clientX: x, clientY: 100, bubbles: true });
        ink.dispatchEvent(Object.assign(event, { pointerId, pointerType }));
      });
    const draw = (pointer: Pointer, x: number) => {
      send("pointerdown", pointer, x);
      send("pointermove", pointer, x + 20);
    };
    const kept = (count: number) => {
      expect(talk.marks.map(({ number }) => number)).toEqual(
        Array.from({ length: count }, (_, index) => index + 1),
      );
      expect(talk.marks.every(({ drawn }) => drawn?.start === 800)).toBe(true);
    };

    // Each way to interrupt a stroke, with the next stroke right behind it.
    draw(pen, 100);
    send("pointercancel", pen, 120, 0);
    kept(1);
    draw([7, "touch"], 400);
    send("pointercancel", [7, "touch"], 420, 0);
    kept(2);
    // Lost capture alone doesn't end the stroke.
    draw(mouse, 700);
    send("lostpointercapture", mouse, 720);
    send("pointermove", mouse, 760);
    send("pointerup", mouse, 760, 0);
    kept(3);
    expect(talk.marks[2]!.drawings[0]).toMatchObject({ kind: "freehand" });
    expect(JSON.stringify(talk.marks[2]!.drawings)).toContain('"x":1520');
    // Chromium on macOS can end a pen stroke as the mouse. The pen then hovers without its capture.
    draw(pen, 1000);
    send("pointerup", mouse, 1020, 0);
    send("lostpointercapture", pen, 1020, 0);
    send("pointermove", pen, 1030, 0);
    kept(4);
    // The pen can also come back with a new ID, or never say that it was lifted.
    draw(pen, 1300);
    send("pointermove", [3, "pen"], 1340);
    draw([4, "pen"], 1600);
    send("pointermove", [4, "pen"], 1630, 0);
    kept(6);
    // A resting hand neither ends nor takes over the stroke of the pen.
    draw(pen, 1900);
    draw([8, "touch"], 2500);
    send("pointerup", [8, "touch"], 2500, 0);
    send("pointerup", pen, 1920, 0);
    kept(7);

    // One step each, also in the middle of a stroke.
    act(() => talk.undo());
    kept(6);
    draw(pen, 1900);
    kept(7);
    act(() => talk.undo());
    kept(6);
    send("pointerup", pen, 1920, 0);
    kept(6);

    // What an interrupted Move or Erase already shows stays, and is one step as well.
    const placed = talk.marks;
    act(() => (talk.tool = "Move"));
    send("pointerdown", pen, 100);
    send("pointermove", pen, 150);
    send("pointercancel", pen, 150, 0);
    expect(talk.marks).not.toEqual(placed);
    act(() => talk.undo());
    expect(talk.marks).toEqual(placed);
    act(() => (talk.tool = "Erase"));
    send("pointerdown", pen, 100);
    send("pointercancel", pen, 100, 0);
    kept(5);
    act(() => talk.undo());
    expect(talk.marks).toEqual(placed);

    // The log says how, never where.
    expect(warn).toHaveBeenCalledTimes(5);
    expect(warn.mock.calls[0]![1]).toEqual({
      event: "pointercancel",
      reason: "pen-pen",
      idChanged: false,
      captureLost: false,
      buttons: 0,
      durationMs: expect.any(Number),
    });
    expect(warn.mock.calls[3]![1]).toMatchObject({ event: "pointerup", reason: "pen-mouse" });

    act(() => (talk.tool = "Draw"));
    draw(pen, 1900);
    await act(async () => talk.send());
    expect(prompt).toHaveBeenCalledOnce();
    const { text } = prompt.mock.calls[0]![0];
    for (const number of [1, 2, 3, 4, 5, 6, 7]) expect(text).toContain(`[${number}] · `);
    expect(talk.marks).toHaveLength(0);
  } finally {
    close();
  }
});

it("takes only appearance and recording preferences from the main window's saved state", () => {
  const appearance = { state: { theme: "dark" }, children: {} };
  expect(
    artifactWindowSnapshot({
      state: { conversation: "calling" },
      children: {
        appShellStore: { state: { workspace: "home" }, children: {} },
        settingsStore: { state: { open: true }, children: { appearance } },
        dictationStore: {
          state: { enabled: true, deviceId: "external", textProcessingMode: "utility" },
        },
      },
    }),
  ).toEqual({
    state: {},
    children: {
      settingsStore: { state: {}, children: { appearance } },
      dictationStore: { state: { deviceId: "external", textProcessingMode: "utility" } },
    },
  });
  expect(artifactWindowSnapshot({ state: {}, children: {} })).toEqual({ state: {}, children: {} });
});
