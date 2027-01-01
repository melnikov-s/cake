import { createStore, mount } from "r-state-tree";
import { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserFiles } from "../../../src/renderer/client/BrowserFiles";
import { BrowserMenuStore } from "../../../src/renderer/stores/BrowserMenuStore";
import { ArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { browserMenus } from "../../../src/renderer/client/BrowserMenus";
import { makeClient } from "../../../src/renderer/client/ClientLive";
import { ClientError } from "../../../src/renderer/client/Client";
import { ConnectionLostError } from "../../../src/renderer/client/command-connection";
import { problemReports } from "../../../src/renderer/diagnostics/problem-reports";
import type { EditorLease } from "../../../src/contracts/vscode/editor-endpoint";
import { commandClientFinishTransport } from "./command-client-finish-transport";
import { hostConnection } from "../../helpers/hostConnection";
import { sessionSummary } from "./fixtures/catalog-fixtures";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../../src/contracts/application/application-data";
import { defaultCakeChatPreferences } from "../../../src/contracts/cake-chats/cake-chat-preferences";

function browserDevices() {
  const files = new BrowserFiles();
  const menus = mount(createStore(BrowserMenuStore));
  return {
    files,
    menus,
    showNotification: vi.fn(async () => undefined),
    setFullscreenSurfaceOpen: vi.fn(async () => undefined),
    [Symbol.dispose]() {
      menus[Symbol.dispose]();
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

// Client routing/security are transport/native boundaries, not UI workflows.
// Use the real runtime, generated RPC client and command adapter; control only
// encoded transport replies. Generated-client retains wire encoding, cancellation,
// attachment ordering and non-retrying Stream tests rather than duplicating them.
describe("Client transport and device integration", () => {
  it("encodes initial project settings and display-name settings saves through the validated Workspace RPC", async () => {
    const state = defaultApplicationState();
    const settings = { ...defaultProjectSettings(), worktreeLanding: "pull-request" as const };
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Success",
      value: { state },
    }));
    const client = makeClient(transport.runtime);
    await client.workspaces.registerProject("/atlas", "Atlas", undefined, settings);
    await client.workspaces.setProjectSettings("/atlas", settings, undefined, "Atlas desktop");
    expect(transport.requests()).toMatchObject([
      { tag: "workspaces.register-project", payload: { path: "/atlas", name: "Atlas", settings } },
      {
        tag: "workspaces.set-project-settings",
        payload: { path: "/atlas", name: "Atlas desktop", settings },
      },
    ]);
  });

  it("routes a dialog-local icon model choice and validated static SVG artwork through Workspace RPC", async () => {
    const artwork = {
      background: "#112233",
      paths: [{ d: "M0 0 L100 0 L50 100 Z", fill: "#aabbcc" }],
    };
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Success",
      value: artwork,
    }));
    const client = makeClient(transport.runtime);
    await expect(
      client.workspaces.generateProjectIcon({ name: "Atlas", model: { source: "utility" } }),
    ).resolves.toEqual(artwork);
    expect(transport.requests()).toMatchObject([
      {
        tag: "workspaces.generate-project-icon",
        payload: { name: "Atlas", model: { source: "utility" } },
      },
    ]);
  });

  it("encodes Cake Chat preferences through the real RPC schema", async () => {
    const preferences = { ...defaultCakeChatPreferences(), instructions: "Keep my guidance" };
    const state = {
      ...defaultApplicationState(),
      cakeChatPreferences: preferences,
    };
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Success",
      value: { state },
    }));
    const client = makeClient(transport.runtime);
    await expect(client.workspaces.setCakeChatPreferences(preferences)).resolves.toEqual(state);
    expect(transport.requests()).toHaveLength(1);
    expect(transport.requests()[0]).toMatchObject({
      tag: "workspaces.set-cake-chat-preferences",
      payload: { preferences },
    });
  });

  it("refuses only a widget save that is larger than the browser's connection accepts", async () => {
    using devices = browserDevices();
    const lineageId = Schema.decodeUnknownSync(ArtifactLineageId)("board");
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Success",
      value: { lineageId, version: 2, value: null },
    }));
    const { artifacts } = makeClient(transport.runtime, {
      kind: "browser",
      connection: hostConnection(),
      saveLimit: 1_000_000,
      openExternalUrl: async () => undefined,
      ...devices,
    });
    // Counted in bytes: each of these characters has two.
    const value = "é".repeat(500_000);
    const save = { lineageId, expectedVersion: 1 };
    const edits = [{ op: "set", path: "", value }] as const;
    const command = (name: string) =>
      artifacts.cakeCall({ lineageId, command: name, input: { ...save, edits } });
    for (const refused of [
      () => artifacts.stateReplace({ ...save, value }),
      () => artifacts.stateUpdate({ ...save, edits }),
      () => command("artifacts.state.update"),
    ])
      await expect(refused()).rejects.toMatchObject({
        kind: "rejected",
        message: expect.stringContaining("This save is too large for a browser: 1.0 MB"),
      });
    expect(transport.requests()).toEqual([]);
    await artifacts.stateReplace({ ...save, value: value.slice(0, 400_000) });
    await artifacts.stateUpdate({ ...save, edits: [{ op: "set", path: "", value: "small" }] });
    expect(transport.requests().map(({ tag }) => tag)).toEqual([
      "artifacts.stateReplace",
      "artifacts.stateUpdate",
    ]);
  });

  it("looks up a session by its exact ID on a remote backend", async () => {
    const summary = sessionSummary({ sessionId: "session", projectPath: "/project" });
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Success",
      value: summary,
    }));
    const client = makeClient(transport.runtime, {
      kind: "remote",
      connection: hostConnection(),
    });
    expect(await client.projectSessions.lookup({ sessionId: "session" })).toMatchObject({
      sessionId: "session",
      projectPath: "/project",
    });
    expect(transport.requests().map(({ tag }) => tag)).toEqual(["projectSessions.lookup"]);
  });

  it("looks up registered chat metadata on a remote backend", async () => {
    const sessionId = `project-chat:${"c".repeat(64)}`;
    const summary = {
      sessionId,
      projectPath: "/new-project",
      title: "New project",
      createdAt: new Date(0).toISOString(),
      modifiedAt: new Date(0).toISOString(),
      messageCount: 0,
      resolved: false,
      unread: false,
    };
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Success",
      value: summary,
    }));
    const client = makeClient(transport.runtime, {
      kind: "remote",
      connection: hostConnection(),
    });
    await expect(client.cakeChats.lookup({ sessionId })).resolves.toEqual(summary);
    expect(transport.requests()).toEqual([
      expect.objectContaining({ tag: "cakeChats.lookup", payload: { sessionId } }),
    ]);
  });

  it("keeps the reason why an unregistered chat lookup failed", async () => {
    const failure = {
      _tag: "CakeChatError",
      operation: "lookup",
      message: "Cake could not find that registered chat.",
    };
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Failure",
      cause: [{ _tag: "Fail", error: failure }],
    }));
    const client = makeClient(transport.runtime, {
      kind: "remote",
      connection: hostConnection(),
    });
    await expect(
      client.cakeChats.lookup({ sessionId: `project-chat:${"d".repeat(64)}` }),
    ).rejects.toMatchObject({
      kind: "rejected",
      operation: "cakeChats.lookup",
      message: failure.message,
    });
    expect(transport.requests().map(({ tag }) => tag)).toEqual(["cakeChats.lookup"]);
  });

  it.each([
    {
      _tag: "ResolutionRejected",
      operation: "resolve",
      sessionIds: ["session"],
      message: "Turn active",
    },
    {
      _tag: "ResolutionCleanupFailed",
      operation: "resolve",
      resolvedSessionIds: ["session"],
      cleanupFailures: [{ workingDirectory: "/tree", message: "Checkout busy" }],
      message: "Resolved; cleanup failed",
    },
  ])("retains validated $_tag through encoded RPC", async (failure) => {
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Failure",
      cause: [{ _tag: "Fail", error: failure }],
    }));
    const client = makeClient(transport.runtime, {
      kind: "remote",
      connection: hostConnection(),
    });
    await expect(client.projectSessions.resolve({ sessionId: "session" })).rejects.toMatchObject({
      kind: "rejected",
      domainFailure: failure,
    });
    expect(transport.requests()).toHaveLength(1);
  });

  it("does not attach malformed failures as committed outcomes or expose arbitrary rejection values", async () => {
    for (const failure of [
      {
        _tag: "ResolutionCleanupFailed",
        resolvedSessionIds: [],
        cleanupFailures: [],
        message: "Invalid",
      },
      { _tag: "ResolutionRejected", sessionIds: [42], message: "Invalid" },
      { _tag: "OtherFailure", sessionIds: ["session"], message: "Unrelated" },
    ]) {
      await using transport = commandClientFinishTransport(() => ({
        _tag: "Failure",
        cause: [{ _tag: "Fail", error: failure }],
      }));
      const client = makeClient(transport.runtime);
      const rejected = await client.projectSessions
        .resolve({ sessionId: "session" })
        .catch((error: unknown) => error);
      expect(rejected).toBeInstanceOf(ClientError);
      expect(rejected).toMatchObject({ domainFailure: undefined });
      expect(transport.requests()).toHaveLength(1);
    }
  });

  it("reports interruption rather than a committed outcome when cancellation wins before the RPC result reaches the Client", async () => {
    const controller = new AbortController();
    const failure = {
      _tag: "ResolutionCleanupFailed",
      operation: "resolve",
      resolvedSessionIds: ["session"],
      cleanupFailures: [{ workingDirectory: "/tree", message: "Busy" }],
      message: "Resolved; cleanup failed",
    };
    await using transport = commandClientFinishTransport(
      () => ({ _tag: "Failure", cause: [{ _tag: "Fail", error: failure }] }),
      () => controller.abort(),
    );
    const client = makeClient(transport.runtime, {
      kind: "remote",
      connection: hostConnection(),
    });
    // A wire response is not yet a delivered Promise outcome. The real RPC
    // cancellation wins here; a fake Runtime.execute rejection hid that boundary.
    await expect(
      client.projectSessions.resolve({ sessionId: "session" }, { signal: controller.signal }),
    ).rejects.toMatchObject({ kind: "interrupted", domainFailure: undefined });
    expect(transport.requests()).toHaveLength(1);
  });

  it("does not repeat a cancelled optional cleanup, and never opens a server file on this device", async () => {
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Success",
      value: { text: "Speech" },
    }));
    const client = makeClient(transport.runtime, { kind: "remote", connection: hostConnection() });
    for (const url of [
      "file:///server/project/file.ts",
      "/server/project/file.ts",
      "vscode://file/server/file.ts",
    ])
      await expect(client.electron.openExternalUrl(url)).rejects.toMatchObject({
        kind: "unsupported",
      });
    expect(transport.requests()).toEqual([]);
    const controller = new AbortController();
    controller.abort();
    await expect(
      client.workspaces.postProcessDictation("Speech", { signal: controller.signal }),
    ).rejects.toMatchObject({ kind: "interrupted" });
    // Cancellation can reach the RPC after admission, but must never replay it.
    expect(transport.requests().length).toBeLessThanOrEqual(1);
  });

  it("keeps whose work a refused stop would have ended", async () => {
    const sharedRun = {
      confirmation: "run-people",
      startedBy: { isCurrentUser: false, name: "Bob Lee" },
      joinedBy: [],
    };
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Failure",
      cause: [
        {
          _tag: "Fail",
          error: { _tag: "SessionChatError", operation: "abort", message: "Refused", sharedRun },
        },
      ],
    }));
    const client = makeClient(transport.runtime);
    await expect(
      client.sessionChats.abort({ sessionId: "session", stop: { by: "user" } }),
    ).rejects.toMatchObject({ kind: "rejected", message: "Refused", sharedRun });
  });

  it("holds a message until the browser is connected, then sends it under one ID", async () => {
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Failure",
      cause: [
        {
          _tag: "Fail",
          error: { _tag: "SessionChatError", operation: "prompt", message: "Model unavailable" },
        },
      ],
    }));
    using devices = browserDevices();
    const connection = hostConnection(false);
    const client = makeClient(transport.runtime, {
      kind: "browser",
      connection,
      openExternalUrl: async () => undefined,
      ...devices,
    });
    const input = {
      sessionId: "session",
      text: "Wait for a connection",
      attachments: [],
      renderUserMessageAsMarkdown: false,
      clientId: "00000000-0000-4000-8000-000000000001",
    };
    const sent = client.sessionChats.prompt(input);
    sent.catch(() => undefined);
    await vi.waitFor(() => expect(client.outbox?.state(input.clientId)).toBe("waiting"));
    expect(transport.requests()).toEqual([]);
    connection.connectionChanged(true);
    await expect(sent).rejects.toMatchObject({ kind: "rejected", message: "Model unavailable" });
    expect(transport.requests()).toMatchObject([{ tag: "sessionChats.prompt", payload: input }]);
  });

  it("reports a Stop that a lost connection cut off, but not a message it sends again", async () => {
    await using transport = commandClientFinishTransport(() => ({
      _tag: "Success",
      value: "00000000-0000-4000-8000-000000000001",
    }));
    using devices = browserDevices();
    const report = vi.spyOn(problemReports, "report");
    const execute = vi
      .spyOn(transport.runtime, "execute")
      .mockRejectedValueOnce(new ConnectionLostError("request", "The connection ended"));
    const client = makeClient(transport.runtime, {
      kind: "browser",
      connection: hostConnection(),
      openExternalUrl: async () => undefined,
      ...devices,
    });
    const reported = () => report.mock.calls.map(([, source]) => source);
    const target = { sessionId: "session" };
    await client.sessionChats.prompt({
      ...target,
      text: "Hello",
      attachments: [],
      renderUserMessageAsMarkdown: false,
      clientId: "00000000-0000-4000-8000-000000000001",
    });
    expect(execute.mock.calls.length).toBeGreaterThan(1);
    expect(reported()).toEqual([]);
    execute.mockRejectedValueOnce(new ConnectionLostError("request", "The connection ended"));
    await expect(
      client.sessionChats.abort({ ...target, stop: { by: "user" } }),
    ).rejects.toBeInstanceOf(ConnectionLostError);
    expect(reported()).toMatchObject([{ kind: "request", request: "sessionChats.abort" }]);
    report.mockRestore();
  });

  it("asks again when the server stops while it takes a message back", async () => {
    const requests: string[] = [];
    let stopping = true;
    await using transport = commandClientFinishTransport(({ tag }) => {
      requests.push(tag);
      if (tag === "sessionChats.withdrawMessage" && !stopping)
        return { _tag: "Success", value: "delivered" };
      connection.connectionChanged(false);
      return { _tag: "Failure", cause: [{ _tag: "Interrupt", fiberId: 1 }] };
    });
    using devices = browserDevices();
    const connection = hostConnection();
    const { outbox } = makeClient(transport.runtime, {
      kind: "browser",
      connection,
      openExternalUrl: async () => undefined,
      ...devices,
    });
    const id = "00000000-0000-4000-8000-000000000001";
    const input = {
      sessionId: "session",
      text: "Hello",
      attachments: [],
      clientId: id,
      renderUserMessageAsMarkdown: false,
    };
    outbox!
      .deliver({ operation: "sessionChats.prompt", sessionId: "session", input })
      .catch(() => undefined);
    await vi.waitFor(() => expect(requests).toEqual(["sessionChats.prompt"]));
    const back = outbox!.takeBack(id);
    connection.connectionChanged(true);
    await vi.waitFor(() => expect(requests).toContain("sessionChats.withdrawMessage"));
    stopping = false;
    connection.connectionChanged(true);
    await expect(back).resolves.toBe("delivered");
  });

  it("keeps native-only capabilities local to the browser and opens links on the viewing device", async () => {
    await using transport = commandClientFinishTransport(() => {
      throw new Error("Unexpected network command");
    });
    using devices = browserDevices();
    const openExternalUrl = vi.fn(async () => undefined);
    const client = makeClient(transport.runtime, {
      kind: "browser",
      connection: hostConnection(),
      openExternalUrl,
      ...devices,
    });
    for (const command of [
      () => client.dictation.install(),
      () => client.dictation.detectSpeech({ captureId: "capture", pcm: "AAAAAA==" }),
      () => client.desktopSharing.configure({ enabled: true, bind: "127.0.0.1", port: 4317 }),
      () => client.windowState.load(),
      () => client.electron.chooseProject(),
      () =>
        client.electron.startScreenCapture({
          annotationColor: "yellow",
          dictation: {
            enabled: false,
            muted: false,
            deviceId: "",
            textProcessingMode: "raw",
            recognition: {
              thresholds: { start: 0.6, continuation: 0.4 },
              minimumSpeechMs: 200,
              prerollMs: 600,
              maximumUtteranceSeconds: 30,
            },
          },
          projects: [],
          cakeChats: [],
          appearance: {
            theme: "dark",
            projectAvatarsEnabled: false,
            sessionAvatarsEnabled: false,
            sidebarCharactersEnabled: false,
          },
        }),
      () =>
        client.electron.configureScreenCapture({
          shortcut: "Mod+Shift+6",
          talkAndDrawShortcut: "Mod+Shift+9",
          autoPlaceTalkAndDraw: true,
          maxDimension: 2048,
        }),
      () => client.electron.screenCaptureState(),
      () => client.electron.finishScreenCapture(undefined, "yellow"),
      () =>
        client.electron.copyScreenCapture({
          image: "data:image/png;base64,png",
          annotationText: "1. Note",
        }),
      () => client.vscode.install(),
      () => client.browser.open("session"),
      () => client.models.login({ provider: "test", authType: "api_key" }),
    ])
      await expect(command()).rejects.toMatchObject({ kind: "unsupported" });
    await client.electron.openExternalUrl("https://example.com");
    expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith("https://example.com");
    expect(transport.requests()).toEqual([]);
  });

  it("offers Remove from Recents only for recent browser rail items", async () => {
    using devices = browserDevices();
    const menus = browserMenus(devices.menus);
    const project = {
      path: "/cake",
      x: 0,
      y: 0,
      resolvedWorktreeCount: 0,
      sessionSort: "date" as const,
    };
    void menus.showProjectContextMenu(project);
    const ordinary = devices.menus.items.map((item) => item.label);
    expect(ordinary).not.toContain("Remove from Recents");
    const recentProject = menus.showProjectContextMenu({ ...project, recent: true });
    expect(devices.menus.items.map((item) => item.label)).toEqual([
      "Remove from Recents",
      ...ordinary,
    ]);
    await devices.menus.choose(devices.menus.items[0]!);
    expect(await recentProject).toBe("remove-from-recents");

    const session = menus.showSessionContextMenu({
      sessionId: "session",
      x: 0,
      y: 0,
      resolved: false,
      recent: true,
    });
    expect(devices.menus.items.map((item) => item.label)).toEqual(["Remove from Recents"]);
    await devices.menus.choose(devices.menus.items[0]!);
    expect(await session).toEqual({ action: "remove-from-recents" });
  });

  it.each([true, false])(
    "keeps only Copy Session ID for a historical peer (resolved=%s)",
    async (resolved) => {
      using devices = browserDevices();
      const menu = browserMenus(devices.menus).showSessionContextMenu({
        sessionId: "previous",
        x: 0,
        y: 0,
        resolved,
        historical: true,
        unread: false,
        canReview: true,
      });
      expect(devices.menus.items.map((item) => item.label)).toEqual(["Copy Session ID"]);
      devices.menus.close();
      expect(await menu).toBeUndefined();
    },
  );

  it.each([
    ["019b5f00-0000-7000-8000-0000feedbeef", "feedbeef"],
    [CAKE_CHAT_SESSION_ID, "cake-chat"],
    [`project-chat:${"a".repeat(56)}0badcafe`, "0badcafe"],
    ["native-side-chat", "native-side-chat"],
  ])("copies the ID that agents use for %s", async (sessionId, expected) => {
    using devices = browserDevices();
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const menu = browserMenus(devices.menus).showSessionContextMenu({
      sessionId,
      x: 0,
      y: 0,
      resolved: false,
    });
    await devices.menus.choose(
      devices.menus.items.find((item) => item.label === "Copy Session ID")!,
    );
    await menu;
    expect(writeText).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("offers only branch review in the browser Project Session menu", async () => {
    using devices = browserDevices();
    const showing = browserMenus(devices.menus).showSessionContextMenu({
      sessionId: "project-session",
      x: 0,
      y: 0,
      resolved: false,
      canReview: true,
    });
    const reviewActions = devices.menus.items.filter((item) => item.label?.startsWith("Review "));
    expect(reviewActions).toEqual([{ label: "Review branch", action: "review-branch" }]);
    await devices.menus.choose(reviewActions[0]!);
    expect(await showing).toEqual({ action: "review-branch" });
  });

  it.each([
    [true, "Move to My sessions", "move-to-user"],
    [false, "Move to Delegated", "move-to-delegated"],
  ] as const)(
    "offers the purpose move for the other group (delegated=%s)",
    async (delegated, label, action) => {
      using devices = browserDevices();
      const showing = browserMenus(devices.menus).showSessionContextMenu({
        sessionId: "session",
        x: 0,
        y: 0,
        resolved: false,
        delegated,
      });
      expect(devices.menus.items[0]?.label).toBe(label);
      expect(devices.menus.items.filter((item) => item.label?.startsWith("Move to "))).toHaveLength(
        1,
      );
      await devices.menus.choose(devices.menus.items[0]!);
      expect(await showing).toEqual({ action });
    },
  );

  it.each([
    [undefined, []],
    [false, ["Fast Track"]],
    [true, ["Fast Track ✓"]],
  ] as const)("offers the fast track only if there is a choice (%s)", async (fastTrack, labels) => {
    using devices = browserDevices();
    const showing = browserMenus(devices.menus).showSessionContextMenu({
      sessionId: "session",
      x: 0,
      y: 0,
      resolved: false,
      delegated: true,
      ...(fastTrack === undefined ? null : { fastTrack }),
    });
    const items = devices.menus.items.filter((item) => item.label?.startsWith("Fast Track"));
    expect(items.map((item) => item.label)).toEqual(labels);
    await devices.menus.choose(items[0] ?? devices.menus.items[0]!);
    expect(await showing).toEqual({ action: labels.length ? "fast-track" : "move-to-user" });
  });

  // These two browser-local authorities are device adapters outside the Root
  // tree. Keep their capability lifecycle real rather than hand-assembling peers.
  it("expires browser file capabilities and settles native-menu emulation exactly once", async () => {
    using devices = browserDevices();
    expect(() => devices.files.get("browser-file:expired")).toThrow(
      "Selected browser file is no longer available. Select it again.",
    );
    const chosen = devices.menus.show("Session actions", [{ label: "Rename", action: "rename" }]);
    const rename = devices.menus.items[0];
    if (!rename) throw new Error("Missing registered menu action");
    await devices.menus.choose(rename);
    expect(await chosen).toBe("rename");
    const cancelled = devices.menus.show("Session actions", [
      { label: "Delete", action: "delete" },
    ]);
    devices.menus.close();
    expect(await cancelled).toBeUndefined();
  });

  it.each(["http", "https"] as const)(
    "validates %s editor isolation and releases decoded but unsafe leases",
    async (protocol) => {
      const id = "a".repeat(64);
      const endpoint = `/editor/12/${id}/`;
      const app = new URL(
        protocol === "https" ? "https://cake.example.com/" : "http://127.0.0.1:3000/",
      );
      vi.stubGlobal("window", { location: { href: app.href, protocol: app.protocol } });
      vi.stubGlobal("document", { documentElement: { dataset: { theme: "dark" } } });
      let lease: EditorLease = {
        id,
        endpoint,
        editorPort: 4318,
        editorOrigin: "https://editor.example.com",
      };
      await using transport = commandClientFinishTransport((request) => ({
        _tag: "Success",
        value: request.tag === "vscode.acquire" ? lease : null,
      }));
      using devices = browserDevices();
      const client = makeClient(transport.runtime, {
        kind: "browser",
        connection: hostConnection(),
        openExternalUrl: async () => undefined,
        ...devices,
      });
      expect(await client.vscode.open("/workspace")).toEqual({
        id,
        endpoint:
          protocol === "https"
            ? `https://editor.example.com${endpoint}`
            : `http://127.0.0.1:4318${endpoint}`,
      });
      const unsafe = [
        { ...lease, endpoint: `//evil.test${endpoint}` },
        { ...lease, endpoint: `${endpoint}?redirect=evil` },
        { ...lease, endpoint: `/editor/12/${"b".repeat(64)}/` },
        protocol === "https"
          ? { ...lease, editorOrigin: app.origin }
          : { ...lease, editorPort: 3000 },
      ];
      for (const value of unsafe) {
        lease = value;
        await expect(client.vscode.open("/workspace")).rejects.toMatchObject({
          kind: "rejected",
          operation: "vscode.open",
        });
      }
      expect(transport.requests().filter(({ tag }) => tag === "vscode.release")).toHaveLength(
        unsafe.length,
      );
      // Malformed wire data is rejected by the shared schema before capability use.
      for (const malformed of [
        { ...lease, editorPort: 65536 },
        { ...lease, editorOrigin: "https://user:pass@editor.example.com" },
        { ...lease, editorOrigin: "https://editor.example.com/path" },
        { ...lease, editorOrigin: "https://editor.example.com/#evil" },
        { ...lease, editorOrigin: "//editor.example.com" },
        { ...lease, editorOrigin: "https://editor.example.com:443" },
      ]) {
        lease = malformed;
        await expect(client.vscode.open("/workspace")).rejects.toBeInstanceOf(ClientError);
      }
      lease = { id, endpoint };
      await expect(client.vscode.open("/workspace")).rejects.toBeInstanceOf(ClientError);
    },
  );

  it("dispatches connected provider/settings/workspace reads through the backend", async () => {
    await using transport = commandClientFinishTransport((request) => ({
      _tag: "Success",
      value:
        request.tag === "nonChatModels.list"
          ? []
          : request.tag === "nonChatModels.updatePreference"
            ? {}
            : request.tag === "filesystem.read-workspace-file"
              ? { content: "server content" }
              : null,
    }));
    const client = makeClient(transport.runtime, {
      kind: "remote",
      connection: hostConnection(),
    });
    await client.models.login({ provider: "test", authType: "api_key" });
    await client.models.logout({ provider: "test" });
    await client.sessionChats.login({ sessionId: "session", provider: "test", authType: "oauth" });
    await client.sessionChats.logout({ sessionId: "session", provider: "test" });
    expect(await client.nonChatModels.list()).toEqual([]);
    await client.nonChatModels.updatePreference({ type: "image", preference: null });
    expect(await client.filesystem.readFile("/server/project", "note.txt")).toBe("server content");
    expect(transport.requests()).toHaveLength(7);
  });
});
