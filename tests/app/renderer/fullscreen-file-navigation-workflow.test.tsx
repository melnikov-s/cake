/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CakeArtifactV1 } from "../../../src/contracts/artifacts/artifact-contract";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { PreparedFileLocation } from "../../../src/contracts/filesystem/file-location";
import type { Client } from "../../../src/renderer/client/Client";
import { RendererRoot } from "../../../src/renderer/components/renderer-root";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { artifactRevision, referenceMetadata } from "./artifact-reference-workflow-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const unexpected = () => {
  throw new Error("Unexpected navigation");
};
const answer = (id: string, text: string): UiPart => ({
  kind: "text",
  id,
  role: "assistant",
  text,
  status: "complete",
});
const picture = (name: string) => answer(name, `![${name}](/tmp/${name}.png)`);
const publication = (artifactId: string): UiPart => ({
  kind: "tool",
  id: `publish-${artifactId}`,
  name: "cake",
  input: "",
  state: "success",
  artifactId,
  artifactReference: `cake://artifact/${artifactId}@r1`,
});

type FindFiles = Client["sessionChats"]["findFiles"];
type FilePage = Awaited<ReturnType<FindFiles>>;
type Artifact = Pick<CakeArtifactV1, "kind" | "payload">;
const fileArtifact = (name: string, mimeType: string, content: string) =>
  ({
    kind: "file",
    payload: { name, mimeType, data: btoa(content), byteSize: content.length },
  }) as Artifact;

function openChat(
  parts: UiPart[],
  {
    findFiles = async () => ({ parts: [] }),
    historyCursor,
    artifacts = {},
    prepared = {},
  }: {
    findFiles?: FindFiles;
    historyCursor?: string;
    artifacts?: Record<string, Artifact>;
    prepared?: Record<string, PreparedFileLocation>;
  } = {},
) {
  const sessionId = "session-1";
  const readImage = vi.fn<Client["filesystem"]["readImage"]>(async (_scope, path) => {
    if (path.includes("missing")) throw new Error(`Not found: ${path}`);
    return { data: btoa(path), mimeType: "image/png" };
  });
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: [sessionSummary({ sessionId, title: "Pictures", projectPath: "/project" })],
    browserHost: true,
    editorAvailable: false,
    client: {
      electron: { setFullscreenSurfaceOpen: async () => undefined },
      projectSessions: { open: async () => undefined },
      workspaces: { loadStagedSlashCommands: async () => [] },
      sessionChats: { findFiles },
      filesystem: {
        readImage,
        prepareFileLocation: async ({ location }) => {
          const file = prepared[location.path];
          if (!file) throw new Error(`Not found: ${location.path}`);
          return file;
        },
      },
      linkedFiles: { local: false, address: (token: string) => `/linked-files/${token}` },
      artifacts: {
        effective: async () => [],
        referenceMetadata: async (reference) => {
          const metadata = referenceMetadata(reference);
          const kind = artifacts[metadata.lineage.id]?.kind ?? "markdown";
          return { ...metadata, revision: { ...metadata.revision, kind } };
        },
        readExact: async (id, revision) => {
          const content = artifactRevision(id, revision);
          const artifact = artifacts[id];
          if (!artifact) throw new Error("This artifact was deleted");
          return {
            ...content,
            metadata: { ...content.metadata, kind: artifact.kind },
            snapshot: { ...content.snapshot, ...artifact, title: id } as CakeArtifactV1,
          };
        },
      },
    },
  });
  const conversation = fixture.models.projectConversation(sessionId, "/project");
  const snapshot: ConversationSnapshot = {
    sessionId,
    sessionFile: "/sessions/session-1.jsonl",
    parts,
    ...(historyCursor ? { historyCursor } : null),
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: false,
    diagnostics: [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: { statuses: [] },
    tree: [],
  };
  applyConversationUpdate(conversation, { _tag: "Snapshot", revision: 1, snapshot });
  fixture.root.navigationStore.selectProjectSession(sessionId);
  fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
  fixture.root.sessionLayoutStore.ensureSession(sessionId);
  const { chatStore } = fixture.root.sessionRegistry.load(
    sessionId,
    "/project",
  ).conversationSessionStore;
  chatStore.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" });
  const view = render(
    <RendererRoot
      rootStore={fixture.root}
      openExternalUrl={unexpected}
      openSession={unexpected}
      openSubagent={unexpected}
      openTodo={unexpected}
    />,
  );
  const user = userEvent.setup();
  return {
    user,
    readImage,
    fixture,
    chatStore,
    async open(name: string) {
      const opener = await screen.findByRole("button", { name: `View ${name} enlarged` });
      await user.click(opener);
      return opener;
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

const viewer = () => screen.getByRole("dialog");
const title = () => within(viewer()).getByRole("heading", { level: 2 }).textContent;
const shows = (name: string) => waitFor(() => expect(title()).toBe(name));
const arrow = (direction: "Previous" | "Next", noun = "image") =>
  within(viewer()).getByRole("button", { name: `${direction} ${noun}` });
const ends = () =>
  (["Previous", "Next"] as const).filter(
    (direction) => arrow(direction).getAttribute("aria-disabled") === "true",
  );
const press = (key: "ArrowLeft" | "ArrowRight", target?: Element, init?: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => void (target ?? document.activeElement ?? document.body).dispatchEvent(event));
  return event.defaultPrevented;
};
type Point = readonly [x: number, y: number];
const touch = ([clientX, clientY]: Point) => ({ clientX, clientY });
function swipe(target: Element, from: Point, to: Point) {
  fireEvent.touchStart(target, { touches: [touch(from)] });
  fireEvent.touchMove(target, { touches: [touch(to)] });
  fireEvent.touchEnd(target, { touches: [], changedTouches: [touch(to)] });
}

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: query === "(prefers-reduced-motion: reduce)",
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL() {} }),
  );
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "fullscreenElement");
  vi.unstubAllGlobals();
});

describe("going through the images of a chat in full screen", () => {
  it("follows the chat, stops at both ends, skips other types and passes a missing file", async () => {
    using chat = openChat([
      { kind: "text", id: "question", role: "user", text: "Compare these", status: "complete" },
      ...["first", "second"].map((name): UiPart => ({
        kind: "attachment",
        id: name,
        name: `${name}.png`,
        mediaType: "image/png",
        attachmentKind: "image",
        data: btoa(name),
      })),
      answer("sound", "[Recording](/tmp/talk.mp3)"),
      answer("several", "![third](/tmp/third.png)\n\n![fourth](/tmp/missing.png)"),
      picture("fifth"),
    ]);
    const opener = await chat.open("third");
    await shows("third");
    expect(within(viewer()).getByText("3 of 5")).toBeDefined();
    expect(ends()).toEqual([]);

    await chat.user.click(arrow("Next"));
    await shows("fourth");
    expect(await within(viewer()).findByText("Not found: /tmp/missing.png")).toBeDefined();
    await chat.user.click(arrow("Next"));
    await shows("fifth");
    expect(within(viewer()).getByText("5 of 5")).toBeDefined();
    expect(ends()).toEqual(["Next"]);
    await chat.user.click(arrow("Next"));
    await shows("fifth");

    for (const name of ["fourth", "third", "second.png", "first.png"]) {
      expect(press("ArrowLeft")).toBe(true);
      await shows(name);
    }
    expect(ends()).toEqual(["Previous"]);
    press("ArrowLeft");
    await shows("first.png");

    await chat.user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("shows no arrows for a single image", async () => {
    using chat = openChat([picture("only"), answer("prose", "No more")]);
    await chat.open("only");
    await shows("only");
    expect(within(viewer()).queryByRole("button", { name: /^(Previous|Next)/ })).toBeNull();
    expect(within(viewer()).queryByText(/ of /)).toBeNull();
    expect(press("ArrowRight")).toBe(false);
  });

  it("leaves the arrow keys to what needs them", async () => {
    using chat = openChat([picture("one"), picture("two")]);
    await chat.open("one");
    await shows("one");
    const content = within(viewer()).getByRole("figure");
    expect(press("ArrowRight", content, { shiftKey: true })).toBe(false);
    for (const tag of ["input", "audio", "video", "select"]) {
      const control = content.appendChild(document.createElement(tag));
      expect(press("ArrowRight", control)).toBe(false);
      control.remove();
    }
    const wide = content.appendChild(document.createElement("pre"));
    wide.style.overflowX = "auto";
    Object.defineProperty(wide, "scrollWidth", { value: 900 });
    expect(press("ArrowRight", wide)).toBe(false);
    wide.remove();
    await shows("one");
    // A video that fills the screen keeps its keys, but on an iPad the whole app can fill it.
    const fillScreen = (element: Element) =>
      Object.defineProperty(document, "fullscreenElement", { configurable: true, value: element });
    fillScreen(content);
    expect(press("ArrowRight", content)).toBe(false);
    fillScreen(document.documentElement);
    expect(press("ArrowRight", content)).toBe(true);
    await shows("two");
  });

  it("swipes with one finger, and not while zooming or moving around", async () => {
    using chat = openChat([picture("one"), picture("two")]);
    await chat.open("one");
    await shows("one");
    const image = within(viewer()).getByRole("img", { name: "one" });
    // Short, mostly vertical, and from the edge where the browser goes back.
    swipe(image, [300, 300], [270, 300]);
    swipe(image, [300, 300], [230, 380]);
    swipe(image, [5, 300], [200, 300]);
    // Two fingers, of which one lifts first.
    fireEvent.touchStart(image, { touches: [touch([300, 300])] });
    fireEvent.touchStart(image, { touches: [touch([300, 300]), touch([400, 300])] });
    fireEvent.touchEnd(image, {
      touches: [touch([300, 300])],
      changedTouches: [touch([400, 300])],
    });
    fireEvent.touchEnd(image, { touches: [], changedTouches: [touch([100, 300])] });
    vi.stubGlobal("visualViewport", { scale: 2 });
    swipe(image, [300, 300], [100, 300]);
    expect(press("ArrowRight")).toBe(false);
    vi.stubGlobal("visualViewport", { scale: 1 });
    await shows("one");

    swipe(image, [300, 300], [200, 310]);
    await shows("two");
    swipe(within(viewer()).getByRole("figure"), [200, 300], [300, 300]);
    await shows("one");
  });
});

describe("images that the chat has not loaded", () => {
  const found = (parts: UiPart[], cursor?: string): FilePage => ({
    parts,
    ...(cursor ? { cursor } : null),
  });

  it("are reached beyond a compaction, without adding messages to the chat", async () => {
    const pages: Record<string, FilePage> = {
      recent: found([picture("older-1"), picture("older-2")], "old"),
      old: found([picture("oldest")]),
    };
    const findFiles = vi.fn<FindFiles>(async ({ cursor }) => pages[cursor]!);
    // React's strict mode opens the viewer twice.
    const searches = () => [...new Set(findFiles.mock.calls.map(([{ cursor }]) => cursor))];
    using chat = openChat(
      [
        {
          kind: "compaction",
          id: "compaction",
          summary: "What was said before",
          tokensBefore: 100_000,
        },
        picture("loaded"),
      ],
      { findFiles, historyCursor: "recent" },
    );
    await chat.open("loaded");
    await waitFor(() => expect(arrow("Previous").getAttribute("aria-disabled")).toBe("false"));
    // Only as far as the next image, so the number of all images is not known yet.
    expect(searches()).toEqual(["recent"]);
    expect(findFiles).toHaveBeenLastCalledWith(
      { sessionId: "session-1", cursor: "recent", direction: "previous", type: "image" },
      expect.anything(),
    );
    expect(within(viewer()).queryByText(/ of /)).toBeNull();
    for (const name of ["older-2", "older-1", "oldest"]) {
      press("ArrowLeft");
      await shows(name);
    }
    expect(await within(viewer()).findByText("1 of 4")).toBeDefined();
    expect(searches()).toEqual(["recent", "old"]);
    expect(ends()).toEqual(["Previous"]);
    expect(chat.chatStore.parts.map(({ id }) => id)).toEqual(["compaction", "loaded"]);
  });

  it("are shown when they arrive after the key was pressed, and can be tried again", async () => {
    const pending = Promise.withResolvers<FilePage>();
    let offline = true;
    const findFiles = vi.fn<FindFiles>(() =>
      offline ? Promise.reject(new Error("Offline")) : pending.promise,
    );
    using chat = openChat([picture("one"), picture("two")], {
      findFiles,
      historyCursor: "recent",
    });
    await chat.open("one");
    await waitFor(() => expect(findFiles).toHaveBeenCalled());
    await act(async () => undefined);
    const before = findFiles.mock.calls.length;
    offline = false;
    press("ArrowLeft");
    expect(findFiles).toHaveBeenCalledTimes(before + 1);
    await shows("one");
    await act(async () => pending.resolve(found([picture("zero")])));
    await shows("zero");
  });

  it("stops reading when the viewer closes", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    using chat = openChat([picture("one"), picture("two")], {
      findFiles: (_search, options) => {
        signals.push(options?.signal);
        return new Promise(() => undefined);
      },
      historyCursor: "recent",
    });
    await chat.open("one");
    await waitFor(() => expect(signals.at(-1)?.aborted).toBe(false));
    await chat.user.keyboard("{Escape}");
    expect(signals.every((signal) => signal?.aborted)).toBe(true);
    expect(chat.chatStore.fileViewers).toHaveLength(0);
  });

  it("are found on both sides of a place that the user jumped to", async () => {
    const findFiles = vi.fn<FindFiles>(async ({ direction }) => found([picture(direction)]));
    using fixture = createRendererStoreFixture({ client: { sessionChats: { findFiles } } });
    const chat = fixture.root.cakeChatCollectionStore.registry.load(
      `project-chat:${"a".repeat(64)}`,
    );
    chat.projectChatScrollNavigator.window = {
      parts: [picture("middle")],
      cursor: "before",
      newerCursor: "after",
    };
    const { chatStore } = chat.conversationSessionStore;
    chatStore.openFile({ id: "viewer", key: "middle:file:/tmp/middle.png", type: "image" });
    await waitFor(() =>
      expect(chatStore.fileViewers[0]?.position).toEqual({ number: 2, total: 3 }),
    );
    expect(findFiles.mock.calls.map(([{ cursor, direction }]) => [cursor, direction])).toEqual([
      ["before", "previous"],
      ["after", "next"],
    ]);
  });
});

describe("going through other files in full screen", () => {
  it("goes from PDF to PDF past other artifacts and a deleted one", async () => {
    using chat = openChat(["plan", "image", "gone", "notes", "invoice"].map(publication), {
      artifacts: {
        plan: fileArtifact("plan.pdf", "application/pdf", "%PDF-1"),
        image: fileArtifact("image.png", "image/png", "png"),
        notes: { kind: "markdown", payload: { markdown: "Notes" } } as Artifact,
        invoice: fileArtifact("invoice.pdf", "application/pdf", "%PDF-2"),
      },
    });
    await chat.user.click(await screen.findByRole("button", { name: "View plan fullscreen" }));
    await shows("plan");
    await waitFor(() => expect(arrow("Next", "PDF")).toBeDefined());
    expect(await within(viewer()).findByText("1 of 2")).toBeDefined();
    press("ArrowRight");
    await shows("invoice");
    expect(arrow("Next", "PDF").getAttribute("aria-disabled")).toBe("true");
    press("ArrowLeft");
    await shows("plan");
  });

  it("goes from a linked recording to the next one", async () => {
    const media = (path: string, token: string): PreparedFileLocation => ({
      viewer: "media",
      path,
      token: token.repeat(64),
      mediaType: "audio",
      byteSize: 10,
    });
    using chat = openChat(
      [
        answer("one", "[First talk](/tmp/one.mp3)"),
        answer("shot", "![Shot](/tmp/shot.png)"),
        answer("two", "[Second talk](/tmp/two.mp3) and [a lost one](/tmp/lost.mp3)"),
      ],
      {
        prepared: {
          "/tmp/one.mp3": media("/tmp/one.mp3", "a"),
          "/tmp/two.mp3": media("/tmp/two.mp3", "b"),
        },
      },
    );
    await chat.user.click(await screen.findByRole("link", { name: "First talk" }));
    await shows("/tmp/one.mp3");
    await chat.user.click(arrow("Next", "audio file"));
    await shows("/tmp/two.mp3");
    expect(viewer().querySelector("audio")?.getAttribute("src")).toBe(
      `/linked-files/${"b".repeat(64)}`,
    );
    await chat.user.click(arrow("Next", "audio file"));
    await shows("lost.mp3");
    expect(await within(viewer()).findByText("Not found: /tmp/lost.mp3")).toBeDefined();
    await chat.user.click(arrow("Previous", "audio file"));
    await shows("/tmp/two.mp3");
  });
});
