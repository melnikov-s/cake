import { EventEmitter } from "node:events";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { PassThrough } from "node:stream";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VsCodeServerRuntime,
  type ServerInstance,
} from "../../../../src/services/vscode/VsCodeServerRuntime";
import type { CompanionManifest } from "../../../../src/services/vscode/vscode-profile";

const companionManifest: CompanionManifest = {
  name: "cake-companion",
  displayName: "Cake Companion",
  description: "Test companion",
  version: "0.0.0",
  publisher: "cake",
  private: true,
  license: "UNLICENSED",
  engines: { vscode: "*" },
  main: "./extension.js",
  activationEvents: [],
  contributes: { commands: [] },
};

type RuntimeProps = ConstructorParameters<typeof VsCodeServerRuntime>[0];

interface RuntimeOverrides {
  root: string;
  companionSource?: string;
  companionThemes?: RuntimeProps["companionThemes"];
  sendTo?: RuntimeProps["sendTo"];
  pollUntil?: RuntimeProps["pollUntil"];
  spawnServer?: RuntimeProps["spawnServer"];
}

function createRuntime({
  root,
  companionSource = "module.exports = {};\n",
  companionThemes = [],
  sendTo = () => undefined,
  pollUntil = async (_key, check, _interval, _timeout, failure) => {
    const value = check();
    if (value !== undefined) return value;
    throw new Error(failure);
  },
  spawnServer,
}: RuntimeOverrides) {
  const runtime: VsCodeServerRuntime = new VsCodeServerRuntime({
    root,
    ...(spawnServer ? { spawnServer } : null),
    companionManifest,
    companionSource,
    companionThemes,
    customPath: () => undefined,
    sendTo,
    stateChanged: () => undefined,
    scheduleIdleEviction: () => undefined,
    cancelIdleEviction: () => undefined,
    invalidateServer: () => undefined,
    evictServer: async () => undefined,
    pollUntil,
    acquireServer: (workspacePath, binary, signal): Promise<ServerInstance> =>
      startRuntimeServer(runtime, workspacePath, binary, signal),
  });
  return runtime;
}

async function startRuntimeServer(
  runtime: VsCodeServerRuntime,
  workspacePath: string,
  binary: string,
  signal?: AbortSignal,
) {
  const instance = await runtime.createServer(workspacePath, binary, signal);
  try {
    await runtime.waitForServerReady(instance, signal);
    return instance;
  } catch (error) {
    await runtime.releaseServer(instance);
    throw error;
  }
}

function seedLease(runtime: VsCodeServerRuntime, connectionId: number, workspacePath: string) {
  runtime["leases"].set(connectionId, {
    id: "lease",
    connectionId,
    workspacePath,
    presentedWorkspacePath: workspacePath,
    url: "http://127.0.0.1:4321/",
    cookie: "code-server-session=server-secret",
    revocation: new AbortController(),
    flavor: "codeserver",
    visible: true,
  });
}

describe("VsCodeServerRuntime startup", () => {
  let root: string | undefined;
  let runtime: VsCodeServerRuntime | undefined;

  afterEach(async () => {
    runtime?.disposeAll();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it.skipIf(process.platform === "win32")(
    "releases the server's wrapper and extension hosts with its owned process group",
    async () => {
      root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
      const child = Object.assign(new EventEmitter(), {
        pid: 900_001,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(() => true),
      });
      const spawnServer = vi.fn(() => {
        queueMicrotask(() => child.stdout.write("HTTP server listening on http://127.0.0.1\n"));
        return child;
      });
      const kill = vi.spyOn(process, "kill").mockReturnValue(true);
      try {
        runtime = createRuntime({ root, spawnServer: spawnServer as never });
        const instance = await startRuntimeServer(runtime, root, "/fake/code-server");
        expect(spawnServer).toHaveBeenCalledWith(
          "/fake/code-server",
          expect.any(Array),
          expect.objectContaining({ detached: true }),
        );
        let stopped = false;
        const releasing = runtime.releaseServer(instance).then(() => {
          stopped = true;
        });
        expect(kill).toHaveBeenCalledExactlyOnceWith(-child.pid, "SIGTERM");
        await Promise.resolve();
        expect(stopped).toBe(false);
        expect(child.stdout.isPaused()).toBe(false);
        child.emit("exit", 0);
        child.emit("close", 0);
        await releasing;
        expect(stopped).toBe(true);
        expect(child.kill).not.toHaveBeenCalled();
        expect(runtime["servers"].size).toBe(0);
      } finally {
        kill.mockRestore();
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "finishes stopping an owned group that ignores SIGTERM",
    async () => {
      root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
      const child = Object.assign(new EventEmitter(), {
        pid: 900_002,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(() => true),
      });
      const spawnServer = vi.fn(() => {
        queueMicrotask(() => child.stdout.write("HTTP server listening on http://127.0.0.1\n"));
        return child;
      });
      const kill = vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
        if (signal === "SIGKILL") child.emit("close", null);
        return true;
      });
      try {
        runtime = createRuntime({ root, spawnServer: spawnServer as never });
        const instance = await startRuntimeServer(runtime, root, "/fake/code-server");
        vi.useFakeTimers();
        const stopping = runtime.releaseServer(instance);
        expect(kill).toHaveBeenCalledExactlyOnceWith(-child.pid, "SIGTERM");
        await vi.advanceTimersByTimeAsync(2_000);
        await stopping;
        expect(kill.mock.calls).toEqual([
          [-child.pid, "SIGTERM"],
          [-child.pid, "SIGKILL"],
        ]);
      } finally {
        vi.useRealTimers();
        kill.mockRestore();
      }
    },
  );

  it.each([
    ["openvscode-server", ["--default-folder"]],
    ["code-server", []],
  ])("opens the workspace folder in %s", async (binary, folderFlag) => {
    root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(() => {
        child.emit("close", 0);
        return true;
      }),
    });
    const spawnServer = vi.fn((_binary: string, _args: string[]) => {
      queueMicrotask(() => child.stdout.write("Extension host agent listening on 1234\n"));
      return child;
    });
    runtime = createRuntime({ root, spawnServer: spawnServer as never });
    const instance = await startRuntimeServer(runtime, root, `/fake/${binary}`);
    const args = spawnServer.mock.calls[0]![1];
    const userData = args.indexOf("--user-data-dir");
    const telemetry = binary === "openvscode-server" ? ["--disable-telemetry"] : [];
    expect(args.slice(userData + 2)).toEqual([...telemetry, ...folderFlag, root]);
    await runtime.releaseServer(instance);
  });

  it("kills a spawned server when startup is canceled", async () => {
    root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
    const companionSource = "module.exports = {};\n";
    let spawned!: () => void;
    const didSpawn = new Promise<void>((resolvePromise) => {
      spawned = resolvePromise;
    });
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      kill: ReturnType<typeof vi.fn>;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = vi.fn(() => {
      child.emit("exit", 0);
      child.emit("close", 0);
      return true;
    });
    const spawnServer = vi.fn(() => {
      spawned();
      return child;
    });
    runtime = createRuntime({ root, companionSource, spawnServer: spawnServer as never });
    const controller = new AbortController();

    const starting = startRuntimeServer(runtime, root, "/fake/code-server", controller.signal);
    await didSpawn;
    controller.abort();

    await expect(starting).rejects.toBeDefined();
    expect(child.kill).toHaveBeenCalled();
    expect(runtime["servers"].size).toBe(0);
  });

  it("does not register a server that becomes ready after runtime disposal", async () => {
    root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
    const companionSource = "module.exports = {};\n";
    let spawned!: () => void;
    const didSpawn = new Promise<void>((resolvePromise) => {
      spawned = resolvePromise;
    });
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      kill: ReturnType<typeof vi.fn>;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = vi.fn(() => {
      child.emit("exit", 0);
      child.emit("close", 0);
      return true;
    });
    runtime = createRuntime({
      root,
      companionSource,
      spawnServer: vi.fn(() => {
        spawned();
        return child;
      }) as never,
    });

    const starting = startRuntimeServer(runtime, root, "/fake/code-server");
    await didSpawn;
    runtime.disposeAll();
    child.stdout.write("HTTP server listening on http://127.0.0.1\n");

    await expect(starting).rejects.toThrow("disposed");
    expect(child.kill).toHaveBeenCalled();
    expect(runtime["servers"].size).toBe(0);
  });

  it("returns resolved reveal locations and transports location-only highlight replacements", async () => {
    root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
    const received: unknown[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(
            JSON.stringify({ outcome: { view: "file", fallback: "no-changes" }, locations: [] }),
          );
      });
    });
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const companionPort = (server.address() as AddressInfo).port;
    runtime = createRuntime({ root });
    const resolvedRoot = await realpath(root);
    runtime["servers"].set(resolvedRoot, {
      workspacePath: resolvedRoot,
      child: { kill: () => undefined, removeAllListeners: () => undefined } as never,
      port: 1,
      token: "token",
      flavor: "codeserver",
      binary: "/fake/code-server",
      lastUsedAt: 0,
      viewers: 1,
    });
    runtime["companionPorts"].set(resolvedRoot, companionPort);

    const outcome = await runtime.reveal(root, {
      kind: "working-directory",
      path: "src/app.ts",
      view: "changes",
    });

    expect(outcome).toEqual({ outcome: { view: "file", fallback: "no-changes" }, locations: [] });
    const locations = [
      {
        kind: "working-directory" as const,
        view: "file" as const,
        path: "src/app.ts",
        range: { start: { line: 1 }, end: { line: 3 } },
      },
    ];
    await runtime.updateSelectionHighlights(root, { locations });
    await runtime.updateSelectionHighlights(root, { locations: [] });
    expect(received).toEqual([
      { type: "reveal", kind: "working-directory", path: "src/app.ts", view: "changes" },
      { type: "selection-highlights", locations },
      { type: "selection-highlights", locations: [] },
    ]);
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  });

  it("destroys an in-flight companion request when canceled", async () => {
    root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
    let requestStarted!: () => void;
    const didStartRequest = new Promise<void>((resolvePromise) => {
      requestStarted = resolvePromise;
    });
    let requestAborted!: () => void;
    const didAbortRequest = new Promise<void>((resolvePromise) => {
      requestAborted = resolvePromise;
    });
    const server = createServer((request) => {
      requestStarted();
      request.once("close", requestAborted);
    });
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const companionPort = (server.address() as AddressInfo).port;
    runtime = createRuntime({ root });
    const resolvedRoot = await realpath(root);
    runtime["servers"].set(resolvedRoot, {
      workspacePath: resolvedRoot,
      child: { kill: () => undefined, removeAllListeners: () => undefined } as never,
      port: 1,
      token: "token",
      flavor: "codeserver",
      binary: "/fake/code-server",
      lastUsedAt: 0,
      viewers: 1,
    });
    runtime["companionPorts"].set(resolvedRoot, companionPort);
    const controller = new AbortController();

    const request = runtime.runScript(root, "return input", null, controller.signal);
    await didStartRequest;
    controller.abort();

    await expect(request).rejects.toBeDefined();
    await didAbortRequest;
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  });

  it("observes the listening message before pausing output", async () => {
    root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
    const companionSource = "module.exports = {};\n";
    const binary = join(root, "fake-code-server");
    await writeFile(
      binary,
      '#!/bin/sh\necho "HTTP server listening on http://127.0.0.1"\nsleep 30\n',
    );
    await chmod(binary, 0o755);

    runtime = createRuntime({ root, companionSource });
    const instance = await runtime["serverFor"](root, binary);
    expect(runtime.status).toBe("ready");
    await runtime.releaseServer(instance);
  });

  it("relays VS Code title-bar and active-context events to the renderer", () => {
    const sendTo = vi.fn();
    runtime = createRuntime({ root: "/unused", sendTo });
    seedLease(runtime, 17, "/project");

    runtime["handleBridgeMessage"](
      Buffer.from(JSON.stringify({ type: "toggle-chat-sidebar", workspace: "/project" })),
    );
    expect(sendTo).toHaveBeenCalledWith(17, {
      type: "embedded-editor-toggle-chat",
      workspacePath: "/project",
    });

    runtime["handleBridgeMessage"](
      Buffer.from(JSON.stringify({ type: "toggle-project-sidebar", workspace: "/project" })),
    );
    expect(sendTo).toHaveBeenCalledWith(17, {
      type: "embedded-editor-toggle-sidebar",
      workspacePath: "/project",
    });

    runtime["handleBridgeMessage"](
      Buffer.from(JSON.stringify({ type: "back-to-agent", workspace: "/project" })),
    );
    expect(sendTo).toHaveBeenCalledWith(17, {
      type: "embedded-editor-back-to-agent",
      workspacePath: "/project",
    });

    runtime["handleBridgeMessage"](
      Buffer.from(
        JSON.stringify({
          type: "open-annotation",
          workspace: "/project",
          sessionId: "session-a",
          threadId: "thread-a",
        }),
      ),
    );
    expect(sendTo).toHaveBeenCalledWith(17, {
      type: "embedded-editor-annotation-opened",
      workspacePath: "/project",
      sessionId: "session-a",
      threadId: "thread-a",
    });

    seedLease(runtime, 17, "/real/project");
    runtime["presentedWorkspacePaths"].set("/real/project", "/linked/project");
    runtime["handleBridgeMessage"](
      Buffer.from(JSON.stringify({ type: "selection-cleared", workspace: "/real/project" })),
    );
    expect(sendTo).toHaveBeenCalledWith(17, {
      type: "embedded-editor-selection-cleared",
      workspacePath: "/linked/project",
    });

    runtime["handleBridgeMessage"](
      Buffer.from(
        JSON.stringify({
          type: "selection",
          workspace: "/real/project",
          path: "src/main.ts",
          startLine: 4,
          endLine: 8,
        }),
      ),
    );
    expect(sendTo).toHaveBeenCalledWith(17, {
      type: "embedded-editor-selection",
      workspacePath: "/linked/project",
      path: "src/main.ts",
      startLine: 4,
      endLine: 8,
    });
  });

  it.each(["before", "after"] as const)(
    "relays exact %s diff snapshots across workspace path mapping",
    (side) => {
      const sendTo = vi.fn();
      runtime = createRuntime({ root: "/unused", sendTo });
      seedLease(runtime, 17, "/real/project");
      runtime["presentedWorkspacePaths"].set("/real/project", "/linked/project");
      const diff = {
        document: {
          uri: "git:/real/project/src/main.ts?revision",
          side,
          range: { start: { line: 4, column: 2 }, end: { line: 9, column: 0 } },
        },
        selectedText: "source from the selected revision\n",
      };
      runtime["handleBridgeMessage"](
        Buffer.from(
          JSON.stringify({
            type: "selection",
            workspace: "/real/project",
            path: "src/main.ts",
            startLine: 4,
            endLine: 8,
            diff,
          }),
        ),
      );
      expect(sendTo).toHaveBeenCalledWith(17, {
        type: "embedded-editor-selection",
        workspacePath: "/linked/project",
        path: "src/main.ts",
        startLine: 4,
        endLine: 8,
        diff,
      });
    },
  );

  it("relays explicit selection actions with their source and note to the renderer", () => {
    const sendTo = vi.fn();
    runtime = createRuntime({ root: "/unused", sendTo });
    seedLease(runtime, 17, "/project");
    seedLease(runtime, 17, "/real/project");
    runtime["presentedWorkspacePaths"].set("/real/project", "/linked/project");
    const selection = {
      workspace: "/real/project",
      path: "src/main.ts",
      startLine: 4,
      startColumn: 2,
      endLine: 5,
      endColumn: 8,
      selectedText: "const answer =\n  calculate();",
      contextBefore: "function run() {",
      contextAfter: "}",
    };

    runtime["handleBridgeMessage"](
      Buffer.from(JSON.stringify({ type: "add-annotation", ...selection, comment: "Why?" })),
    );
    expect(sendTo).toHaveBeenLastCalledWith(17, {
      type: "embedded-editor-annotation-requested",
      workspacePath: "/linked/project",
      path: "src/main.ts",
      startLine: 4,
      startColumn: 2,
      endLine: 5,
      endColumn: 8,
      selectedText: "const answer =\n  calculate();",
      contextBefore: "function run() {",
      contextAfter: "}",
      comment: "Why?",
    });

    runtime["handleBridgeMessage"](
      Buffer.from(JSON.stringify({ type: "add-annotation", ...selection })),
    );
    expect(sendTo).toHaveBeenLastCalledWith(
      17,
      expect.not.objectContaining({ comment: expect.anything() }),
    );

    runtime["handleBridgeMessage"](
      Buffer.from(JSON.stringify({ type: "ask-in-side-chat", ...selection })),
    );
    expect(sendTo).toHaveBeenLastCalledWith(17, {
      type: "embedded-editor-side-chat-requested",
      workspacePath: "/linked/project",
      path: "src/main.ts",
      startLine: 4,
      startColumn: 2,
      endLine: 5,
      endColumn: 8,
      selectedText: "const answer =\n  calculate();",
      contextBefore: "function run() {",
      contextAfter: "}",
    });

    // An empty selection is never an explicit action; the schema rejects it.
    sendTo.mockClear();
    runtime["handleBridgeMessage"](
      Buffer.from(JSON.stringify({ type: "ask-in-side-chat", ...selection, selectedText: "" })),
    );
    expect(sendTo).not.toHaveBeenCalled();
  });

  it("reads editor status from the VS Code companion", async () => {
    root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
    const received: unknown[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ action: "editor.status", active: null, visible: [] }));
      });
    });
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const companionPort = (server.address() as AddressInfo).port;
    const resolvedRoot = await realpath(root);

    try {
      runtime = createRuntime({ root });
      runtime["servers"].set(resolvedRoot, {
        workspacePath: resolvedRoot,
        child: { kill: () => undefined, removeAllListeners: () => undefined } as never,
        port: 1,
        token: "token",
        flavor: "codeserver",
        binary: "/fake/code-server",
        lastUsedAt: 0,
        viewers: 1,
      });
      runtime["companionPorts"].set(resolvedRoot, companionPort);

      await expect(runtime.performEditorAction(root, { type: "editor.status" })).resolves.toEqual({
        action: "editor.status",
        active: null,
        visible: [],
      });
      expect(received).toEqual([{ type: "editor-action", action: { type: "editor.status" } }]);
    } finally {
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });

  it("retires a stopped companion while preserving its replacement's registration", async () => {
    const activeRuntime = createRuntime({ root: "/project" });
    runtime = activeRuntime;
    const post = (type: "hello" | "goodbye", port: number) =>
      activeRuntime["handleBridgeMessage"](
        Buffer.from(JSON.stringify({ type, workspace: "/project", port })),
      );
    post("hello", 4321);
    expect(await runtime["waitForCompanionPort"]("/project")).toBe(4321);
    post("goodbye", 4321);
    expect(runtime["companionPorts"].has("/project")).toBe(false);
    post("hello", 4322);
    post("goodbye", 4321);
    expect(await runtime["waitForCompanionPort"]("/project")).toBe(4322);
  });

  it("keeps a theme change made before the previous companion response arrives", async () => {
    root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
    let receivedDark!: () => void;
    const darkReceived = new Promise<void>((resolve) => {
      receivedDark = resolve;
    });
    let respondToDark!: () => void;
    const received: unknown[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        received.push(message);
        if (message.theme === "dark") {
          respondToDark = () => response.writeHead(204).end();
          receivedDark();
        } else response.writeHead(204).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      runtime = createRuntime({ root });
      seedLease(runtime, 17, "/project");
      runtime["companionPorts"].set("/project", (server.address() as AddressInfo).port);
      runtime["themes"].set("/project", "light");
      const dark = runtime.setTheme(17, "dark");
      await darkReceived;
      // VS Code can render dark before its HTTP acknowledgement reaches Cake.
      await runtime.setTheme(17, "light");
      respondToDark();
      await dark;
      expect(received).toEqual([
        { type: "set-theme", theme: "dark" },
        { type: "set-theme", theme: "light" },
      ]);
      expect(runtime["themes"].get("/project")).toBe("light");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("gives a companion that starts late the newest theme chosen before it was ready", async () => {
    root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
    let deliver!: (message: unknown) => void;
    const delivered = new Promise<unknown>((resolve) => {
      deliver = resolve;
    });
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        response.writeHead(204).end();
        deliver(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const activeRuntime = createRuntime({ root });
      runtime = activeRuntime;
      seedLease(activeRuntime, 17, "/project");
      activeRuntime["servers"].set("/project", {
        workspacePath: "/project",
        child: { kill: () => undefined, removeAllListeners: () => undefined } as never,
        port: 1,
        token: "token",
        flavor: "codeserver",
        binary: "/fake/code-server",
        lastUsedAt: 0,
        viewers: 1,
      });
      activeRuntime["themes"].set("/project", "light");
      await expect(activeRuntime.setTheme(17, "dark")).rejects.toThrow("did not finish starting");
      const { port } = server.address() as AddressInfo;
      activeRuntime["handleBridgeMessage"](
        Buffer.from(JSON.stringify({ type: "hello", workspace: "/project", port })),
      );
      expect(await delivered).toEqual({ type: "set-theme", theme: "dark" });
      expect(activeRuntime["themes"].get("/project")).toBe("dark");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("pushes the current theme to running companions and skips unchanged preferences", async () => {
    root = await mkdtemp(join(tmpdir(), "cake-vscode-runtime-"));
    const received: unknown[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        response.writeHead(204).end();
      });
    });
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const companionPort = (server.address() as AddressInfo).port;

    try {
      runtime = createRuntime({ root });
      seedLease(runtime, 17, "/project");
      runtime["servers"].set("/project", {
        workspacePath: "/project",
        child: { kill: () => undefined, removeAllListeners: () => undefined } as never,
        port: 1,
        token: "token",
        flavor: "codeserver",
        binary: "/fake/code-server",
        lastUsedAt: 0,
        viewers: 1,
      });
      runtime["companionPorts"].set("/project", companionPort);

      await runtime.setTheme(17, "dark");
      await runtime.setTheme(17, "dark");
      expect(received).toEqual([{ type: "set-theme", theme: "dark" }]);

      await runtime.setTheme(17, "light");
      expect(received).toEqual([
        { type: "set-theme", theme: "dark" },
        { type: "set-theme", theme: "light" },
      ]);
    } finally {
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });
});
