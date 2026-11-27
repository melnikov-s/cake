import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import type { FromClientEncoded, FromServerEncoded } from "effect/rpc/RpcMessage";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import type { ElectronRpcTransport } from "../../src/ipc/transport/ElectronRpcTransport";
import type { RpcDocumentLifetimeFixture } from "./fixtures/rpc-document-lifetime-main";

const repositoryRoot = resolve(import.meta.dirname, "../..");

type Renderer = Window & {
  cake: { rpc: ElectronRpcTransport };
  replies: FromServerEncoded[];
};

const connect = (page: Page) =>
  page.evaluate(() => {
    const renderer = window as Renderer;
    renderer.replies = [];
    renderer.cake.rpc.subscribe((message) => renderer.replies.push(message as FromServerEncoded));
  });
const send = (page: Page, message: FromClientEncoded) =>
  page.evaluate((message) => (window as Renderer).cake.rpc.send(message), message);
const request = (page: Page, id: number | string, tag: string) =>
  send(page, { _tag: "Request", id, tag, payload: null, headers: [] });
const ack = (page: Page, requestId: number | string) => send(page, { _tag: "Ack", requestId });
const replies = (page: Page, id: number | string) =>
  page.evaluate(
    (id) =>
      (window as Renderer).replies.filter(
        (message) => "requestId" in message && message.requestId === id,
      ),
    id,
  );

async function identity(page: Page) {
  await request(page, "identity", "fixture.identity");
  await expect.poll(() => replies(page, "identity")).toHaveLength(1);
  const [response] = await replies(page, "identity");
  if (response?._tag === "Exit" && response.exit._tag === "Success") {
    const id = response.exit.value;
    if (typeof id === "number") return id;
  }
  throw new Error(`No connection identity in ${JSON.stringify(response)}`);
}

async function expectLiveTutorDocument(page: Page, id: string, tag: string) {
  await request(page, id, tag);
  await expect
    .poll(() => replies(page, id))
    .toEqual([{ _tag: "Exit", requestId: id, exit: { _tag: "Success", value: true } }]);
}

async function observe(page: Page, id: number) {
  await request(page, id, "application.observeEvents");
  await expect
    .poll(() => replies(page, id))
    .toEqual([
      {
        _tag: "Chunk",
        requestId: id,
        values: [{ type: "renderer-events-ready", channel: "application" }],
      },
    ]);
}

test("native RPC streams retire with their document without disconnecting the window", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-rpc-document-lifetime-"));
  try {
    await Promise.all([
      build({
        entryPoints: [join(import.meta.dirname, "fixtures/rpc-document-lifetime-main.ts")],
        outfile: join(directory, "main.mjs"),
        bundle: true,
        external: ["electron"],
        platform: "node",
        format: "esm",
      }),
      build({
        entryPoints: [join(repositoryRoot, "src/preload/preload.ts")],
        outfile: join(directory, "preload.cjs"),
        bundle: true,
        external: ["electron"],
        platform: "node",
      }),
      ...["target", "other"].map((name) =>
        writeFile(join(directory, `${name}.html`), `<!doctype html><title>${name}</title>`),
      ),
    ]);
    const application = await electron.launch({
      args: [join(directory, "main.mjs")],
      cwd: repositoryRoot,
      env: { ...process.env, CAKE_ELECTRON_SMOKE: "1" },
    });
    try {
      await expect
        .poll(() => application.windows().map((page) => page.url()))
        .toEqual([
          expect.stringMatching(/\/target\.html$/),
          expect.stringMatching(/\/other\.html$/),
        ]);
      const [target, other] = application.windows();
      if (!target || !other) throw new Error("Fixture windows did not load");
      const targetWindow = await application.browserWindow(target);
      const otherWindow = await application.browserWindow(other);
      const nativeId = await targetWindow.evaluate((win) => win.webContents.id);
      expect(await targetWindow.evaluate((win) => win.webContents.getOSProcessId())).not.toBe(
        await otherWindow.evaluate((win) => win.webContents.getOSProcessId()),
      );
      await Promise.all([connect(target), connect(other)]);
      const targetId = await identity(target);
      const otherId = await identity(other);
      expect(targetId).not.toBe(otherId);

      const counts = () =>
        application.evaluate(
          (_, { targetId, otherId }) => {
            const fixture = Reflect.get(
              globalThis,
              "rpcDocumentLifetimeFixture",
            ) as RpcDocumentLifetimeFixture;
            return fixture.counts(targetId, otherId);
          },
          { targetId, otherId },
        );
      const publish = (connectionId: number, count: number) =>
        application.evaluate(
          (_, { connectionId, count }) => {
            const fixture = Reflect.get(
              globalThis,
              "rpcDocumentLifetimeFixture",
            ) as RpcDocumentLifetimeFixture;
            return fixture.publish(connectionId, count);
          },
          { connectionId, count },
        );
      const tutorImportRevoked = () =>
        application.evaluate(() =>
          (
            Reflect.get(globalThis, "rpcDocumentLifetimeFixture") as RpcDocumentLifetimeFixture
          ).tutorImportRevoked(),
        );
      const reload = () =>
        targetWindow.evaluate(async ({ webContents }) => {
          const loaded = new Promise<void>((resolve) =>
            webContents.once("did-finish-load", () => resolve()),
          );
          webContents.reload();
          await loaded;
          return webContents.id;
        });

      await observe(target, 0);
      await observe(other, 0);
      await ack(target, 0);
      await ack(other, 0);
      await expect.poll(counts).toEqual({ target: 1, other: 1, turn: "idle" });
      await expectLiveTutorDocument(target, "pdf-import", "cakeChats.tutorImportPdf");
      await expectLiveTutorDocument(target, "pdf-chunk", "cakeChats.tutorPdfChunk");

      await test.step("same-document navigation preserves an acknowledged stream", async () => {
        await target.evaluate(() => {
          location.hash = "in-page";
        });
        await expect(target).toHaveURL(/#in-page$/);
        expect(await tutorImportRevoked()).toBe(false);
        expect(await publish(targetId, 1)).toBe(1);
        // Getting a second Chunk proves the server consumed the first Chunk's Ack.
        await expect.poll(() => replies(target, 0)).toHaveLength(2);
        await ack(target, 0);
      });

      await test.step("reload releases a stream waiting for Ack and keeps a unary RPC running", async () => {
        expect(await publish(targetId, 1)).toBe(1);
        await expect.poll(() => replies(target, 0)).toHaveLength(3);
        // Deliberately never Ack this Chunk.
        await request(target, 7, "fixture.turn");
        await expect.poll(counts).toEqual({ target: 1, other: 1, turn: "running" });
        expect(await reload()).toBe(nativeId);
        expect(await tutorImportRevoked()).toBe(true);
        await expect.poll(counts).toEqual({ target: 0, other: 1, turn: "running" });
        expect(await publish(targetId, 200)).toBe(0);
      });

      await test.step("replacement can reuse a request id without receiving the old response", async () => {
        await connect(target);
        expect(await identity(target)).toBe(targetId);
        await expectLiveTutorDocument(target, "pdf-chunk", "cakeChats.tutorPdfChunk");
        await observe(target, 7);
        await ack(target, 7);
        await application.evaluate(() => {
          (
            Reflect.get(globalThis, "rpcDocumentLifetimeFixture") as RpcDocumentLifetimeFixture
          ).finishTurn();
        });
        await expect.poll(counts).toEqual({ target: 1, other: 1, turn: "completed" });
        expect(await publish(targetId, 1)).toBe(1);
        await expect
          .poll(async () => (await replies(target, 7)).map((reply) => reply._tag))
          .toEqual(["Chunk", "Chunk"]);
        await ack(target, 7);
      });

      await test.step("crash releases the acknowledged subscriber while WebContents survives", async () => {
        expect(
          await targetWindow.evaluate(async ({ webContents }) => {
            const gone = new Promise<void>((resolve) =>
              webContents.once("render-process-gone", () => resolve()),
            );
            webContents.forcefullyCrashRenderer();
            await gone;
            return webContents.isDestroyed();
          }),
        ).toBe(false);
        await expect.poll(counts).toEqual({ target: 0, other: 1, turn: "completed" });
        expect(await publish(targetId, 200)).toBe(0);
        expect(await publish(otherId, 1)).toBe(1);
        await expect.poll(() => replies(other, 0)).toHaveLength(2);
        await ack(other, 0);

        expect(await reload()).toBe(nativeId);
        // Playwright marks the original Page as crashed permanently; drive the
        // recovered renderer through its original BrowserWindow instead.
        expect(
          await targetWindow.evaluate(({ webContents }) =>
            webContents.executeJavaScript(`
          new Promise(resolve => {
            const rpc = window.cake.rpc;
            const unsubscribe = rpc.subscribe(reply => {
              if (reply._tag !== "Chunk" || reply.requestId !== 7) return;
              rpc.send({ _tag: "Ack", requestId: 7 });
              unsubscribe();
              resolve(reply.values);
            });
            rpc.send({ _tag: "Request", id: 7, tag: "application.observeEvents", payload: null, headers: [] });
          })
        `),
          ),
        ).toEqual([{ type: "renderer-events-ready", channel: "application" }]);
        await expect.poll(counts).toEqual({ target: 1, other: 1, turn: "completed" });
        await targetWindow.evaluate((window) => window.destroy());
        await expect.poll(counts).toEqual({ target: 0, other: 1, turn: "completed" });
        await otherWindow.evaluate((window) => window.destroy());
        await expect.poll(counts).toEqual({ target: 0, other: 0, turn: "completed" });
      });
    } finally {
      // A crashed Playwright target can hang graceful close even after reload.
      const child = application.process();
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        await application.evaluate(({ app }) => {
          setImmediate(() => app.exit(0));
        });
        await exited;
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
