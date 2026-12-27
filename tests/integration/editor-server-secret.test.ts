import { NodeWS } from "@effect/platform-node-shared";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  VsCodeServerRuntime,
  type ServerInstance,
} from "../../src/services/vscode/VsCodeServerRuntime";

const codeServer = "/opt/homebrew/bin/code-server";
// openvscode-server publishes Linux builds only. Name its launcher here to qualify it.
const openVsCodeServer = process.env.CAKE_TEST_OPENVSCODE_SERVER ?? "";

afterEach(() => vi.unstubAllEnvs());

async function startEditor(root: string, binary: string) {
  // code-server also writes logs and settings below the home directory.
  vi.stubEnv("HOME", root);
  // Holds the secret file, so that this test can inspect it.
  vi.stubEnv("TMPDIR", root);
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR"])
    vi.stubEnv(name, undefined);
  // Someone who also runs code-server by hand may have these set.
  vi.stubEnv("HASHED_PASSWORD", "f".repeat(64));
  vi.stubEnv("CODE_SERVER_COOKIE_SUFFIX", "other");
  const project = join(await realpath(root), "project");
  await mkdir(project);
  await writeFile(join(project, "private.txt"), "private contents");
  let instance: ServerInstance | undefined;
  const runtime = new VsCodeServerRuntime({
    root: join(root, "vscode"),
    companionManifest: {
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
    },
    companionSource: "module.exports = {};\n",
    companionThemes: [],
    customPath: () => binary,
    sendTo: () => undefined,
    stateChanged: () => undefined,
    scheduleIdleEviction: () => undefined,
    cancelIdleEviction: () => undefined,
    invalidateServer: () => undefined,
    evictServer: async () => undefined,
    pollUntil: () => Promise.reject(new Error("Unused")),
    acquireServer: async (workspacePath, path, signal) => {
      instance = await runtime.createServer(workspacePath, path, signal);
      return runtime.waitForServerReady(instance, signal);
    },
  });
  const stop = async () => {
    runtime.disposeAll();
    if (instance) await runtime.releaseServer(instance);
    instance = undefined;
  };
  try {
    const lease = await runtime.acquire(1, project, "dark");
    if (!instance) throw new Error("No editor server");
    return { project, lease, instance, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

const get = (url: URL, headers: Record<string, string>) =>
  new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const outgoing = request(url, { headers }, (response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      response.on("end", () =>
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body }),
      );
    });
    outgoing.on("error", reject);
    outgoing.end();
  });

/** The outcome of VS Code's own connection handshake, or the HTTP status that prevented it. */
const connectEditor = (url: URL, headers: Record<string, string>, token: string) =>
  new Promise<string>((resolve, reject) => {
    const target = new URL(`/?reconnectionToken=${crypto.randomUUID()}&reconnection=false`, url);
    target.protocol = "ws:";
    const socket = new NodeWS.WebSocket(target, { headers });
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      socket.terminate();
      resolve(`HTTP ${response.statusCode}`);
    });
    socket.once("open", () => {
      const body = Buffer.from(JSON.stringify({ type: "auth", auth: token, data: "challenge" }));
      const header = Buffer.alloc(13);
      header[0] = 2; // A control message; its id and acknowledgement stay zero.
      header.writeUInt32BE(body.byteLength, 9);
      socket.send(Buffer.concat([header, body]));
    });
    socket.once("message", (data: Buffer) => {
      const message: { type: string; reason?: string } = JSON.parse(data.subarray(13).toString());
      socket.terminate();
      resolve(message.reason ?? message.type);
    });
    socket.on("error", reject);
  });

it.for([codeServer, openVsCodeServer])(
  "%s refuses requests and sockets that lack Cake's secret",
  { timeout: 90_000 },
  async (binary, { skip }) => {
    skip(!existsSync(binary), "This editor server is not installed");
    const root = await mkdtemp(join(tmpdir(), "cake-editor-secret-"));
    const editor = await startEditor(root, binary).catch(async (error: unknown) => {
      await rm(root, { recursive: true, force: true });
      throw error;
    });
    try {
      const { lease, instance, project } = editor;
      const address = new URL(lease.url);
      const own = address.host;
      const foreign = `attacker.example:${address.port}`;
      const file = new URL(
        `/vscode-remote-resource?path=${encodeURIComponent(join(project, "private.txt"))}`,
        address,
      );
      const folder = new URL(`/?folder=${encodeURIComponent(project)}`, address);
      const guess = "0".repeat(64);
      const attempts: Record<string, string>[] = [
        { host: foreign, origin: `http://${foreign}` },
        { host: foreign },
        { host: own },
        { host: own, origin: `http://${own}` },
        {
          host: own,
          origin: `http://${own}`,
          cookie: `code-server-session=${guess}; vscode-tkn=${guess}`,
        },
      ];
      for (const headers of attempts) {
        const attempt = JSON.stringify(headers);
        for (const url of [new URL("/", address), folder, file]) {
          const response = await get(url, headers);
          expect.soft(response.body, attempt).not.toContain("private contents");
          // code-server sends page requests to its login form.
          if (response.status === 302)
            expect.soft(response.headers.location, attempt).toMatch(/login/);
          else expect.soft([401, 403], attempt).toContain(response.status);
        }
        expect
          .soft(await connectEditor(address, headers, ""), attempt)
          .toMatch(/^HTTP 40[13]$|auth mismatch/);
      }

      const authorized = { host: own, origin: `http://${own}`, cookie: lease.cookie };
      expect((await get(folder, authorized)).status).toBe(200);
      expect(await get(file, authorized)).toMatchObject({ status: 200, body: "private contents" });
      expect(await connectEditor(address, authorized, instance.token)).toBe("sign");

      // -E adds each process's environment.
      expect(execFileSync("ps", ["-A", "-E", "-ww", "-o", "command"]).toString()).not.toContain(
        instance.token,
      );
      const holders = async () => {
        const files = (await readdir(root, { recursive: true, withFileTypes: true }))
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name));
        const contents = await Promise.all(files.map((path) => readFile(path)));
        return files.filter((_path, index) => contents[index]?.includes(instance.token));
      };
      const [secretFile, ...others] = await holders();
      if (!secretFile) throw new Error("No secret file");
      expect(others).toEqual([]);
      expect((await stat(secretFile)).mode & 0o777).toBe(0o600);
      await editor.stop();
      expect(await holders()).toEqual([]);
    } finally {
      await editor.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);
