import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { chromium, expect as browserExpect } from "@playwright/test";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import { expect, it } from "vitest";
import { decodeArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { openNetworkListener } from "../../src/server/NetworkListener";
import { ArtifactStorage } from "../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../src/services/storage/ArtifactStorageLive";
import { ClientConnections } from "../../src/services/clients/ClientConnections";
import { InlineWidgets } from "../../src/services/widgets/InlineWidgets";
import { makeInlineWidgetsLive } from "../../src/services/widgets/InlineWidgetsLive";
import { WidgetBrowserOutputs } from "../../src/services/widgets/WidgetBrowserOutputs";
import { makeWidgetBrowserOutputsLive } from "../../src/services/widgets/WidgetBrowserOutputsLive";
import { WidgetPackages } from "../../src/services/widgets/WidgetPackages";
import { compileInlineWidget } from "../../src/services/widgets/inline-widget-service";
import {
  publishInlineWidget,
  revokeInlineWidget,
} from "../../src/services/widgets/inline-widget-document-registry";
import { expectFileArtifactLoads, fileArtifacts } from "../fixtures/file-artifacts";
import { expectPdfArtifact, pdfArtifacts } from "../fixtures/pdf-artifacts";
import { browserBackendAdapter, browserTestModel } from "./fixtures/browser-backend";
import { makeNetworkTestBackend } from "./fixtures/network-backend";

it("selects published widget, HTML, file and PDF artifacts through the real library projection in Chromium", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "cake-browser-artifacts-"))),
        (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
      );
      const storageContext = yield* Layer.build(
        makeArtifactStorageLive(directory).pipe(
          Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
        ),
      );
      const storage = Context.get(storageContext, ArtifactStorage);
      const browserOutputsLayer = makeWidgetBrowserOutputsLive(join(directory, "browser-outputs"));
      const controlled = browserBackendAdapter();
      const backend = yield* makeNetworkTestBackend({
        adapter: controlled.adapter,
        models: [browserTestModel],
      });
      const widgetContext = yield* Layer.build(
        makeInlineWidgetsLive({ publish: publishInlineWidget, revoke: revokeInlineWidget }).pipe(
          Layer.provide(
            Layer.mergeAll(
              browserOutputsLayer,
              Layer.mock(WidgetPackages, { directory: join(directory, "packages") }),
              Layer.succeed(ClientConnections, Context.get(backend.context, ClientConnections)),
            ),
          ),
        ),
      );
      const source = `<h1>Projected widget</h1><a href="#visited">Navigate widget</a><script>try { parent.document.body.dataset.widgetEscape = "yes"; } catch (error) { document.body.dataset.parentDenied = error.name; }</script>`;
      const compiled = yield* Effect.promise(() => compileInlineWidget("html", source, "artifact"));
      const browser = yield* Effect.flatMap(WidgetBrowserOutputs, (outputs) =>
        outputs.retain(compiled),
      ).pipe(Effect.provide(browserOutputsLayer));
      const date = new Date(0).toISOString();
      const publish = (id: string, snapshot: Parameters<typeof storage.publish>[0]["snapshot"]) =>
        storage.publishWithLink(
          {
            lineageId: decodeArtifactLineageId(id),
            expectedLatestRevision: 0,
            snapshot,
            workingDirectory: "/project",
          },
          {
            lineageId: decodeArtifactLineageId(id),
            target: { type: "session", sessionId: controlled.existingId },
            selection: { mode: "follow-latest" },
            createdAt: date,
          },
        );
      yield* publish("browser-widget", {
        protocol: "cake.artifact/v1",
        id: "browser-widget",
        sessionId: controlled.existingId,
        revision: 1,
        kind: "widget",
        title: "Browser widget fixture",
        payload: {
          language: "html",
          source,
          browser,
          brief: "Fixture",
          generationSessionId: "generated",
        },
        fallback: { markdown: "Widget fallback" },
        interaction: { mode: "present" },
      });
      yield* publish("browser-html", {
        protocol: "cake.artifact/v1",
        id: "browser-html",
        sessionId: controlled.existingId,
        revision: 1,
        kind: "html",
        title: "Browser HTML fixture",
        payload: {
          html: `<h1>Projected HTML</h1><script>parent.document.body.dataset.htmlEscape = "yes"</script>`,
        },
        fallback: { markdown: "HTML fallback" },
        interaction: { mode: "present" },
      });
      const files = fileArtifacts(controlled.existingId);
      for (const file of files) yield* publish(file.id, file);
      const pdfs = pdfArtifacts(controlled.existingId);
      for (const { artifact } of pdfs) yield* publish(artifact.id, artifact);
      const listener = yield* openNetworkListener(
        { port: 0, browserAssetsDirectory: resolve("out/browser") },
        {
          homeDirectory: "/home/test",
          cakeChat: {
            agentDirectory: "/agent",
            location: cakeChatLocations.make({
              homeDirectory: "/home/test",
              sessionDirectory: "/chat",
            }),
          },
        },
      ).pipe(
        Effect.provideContext(
          Context.add(
            Context.add(backend.context, ArtifactStorage, storage),
            InlineWidgets,
            Context.get(widgetContext, InlineWidgets),
          ),
        ),
      );
      assert.equal(listener.address._tag, "InetAddressV4");
      const port = listener.address.port;
      yield* Effect.promise(async () => {
        const browser = await chromium.launch({ channel: "chromium-headless-shell" });
        try {
          const page = await browser.newPage();
          page.setDefaultTimeout(15_000);
          await page.goto(`http://127.0.0.1:${port}`);
          await page.getByRole("button", { name: "Artifacts", exact: true }).click();
          // The rail stays open over the library while the pointer is on it.
          await page.mouse.move(640, 450);
          await page.getByRole("button", { name: /Browser widget fixture/ }).click();
          const widget = page.frameLocator('iframe[title="Browser widget fixture"]');
          await browserExpect(
            widget.getByRole("heading", { name: "Projected widget" }),
          ).toBeVisible();
          await browserExpect(widget.locator("body")).toHaveAttribute(
            "data-parent-denied",
            "SecurityError",
          );
          const widgetFrame = page.locator('iframe[title="Browser widget fixture"]');
          expect(await widgetFrame.getAttribute("sandbox")).toBe("allow-scripts allow-downloads");
          const widgetUrl = new URL((await widgetFrame.getAttribute("src")) ?? "");
          expect(`${widgetUrl.origin}${widgetUrl.pathname}`).toMatch(
            new RegExp(`^http://127\\.0\\.0\\.1:${port}/widget-assets/frame/[0-9a-f-]{36}$`),
          );
          expect(widgetUrl.hash).toMatch(/^#cake-widget=/);
          expect(
            JSON.parse(decodeURIComponent(widgetUrl.hash.slice("#cake-widget=".length))),
          ).toMatchObject({
            presentation: "workspace",
            theme: { colorScheme: "light", tokens: { background: expect.any(String) } },
          });
          await widget.getByRole("link", { name: "Navigate widget" }).click();
          await browserExpect
            .poll(() => page.frame({ url: /widget-assets\/frame/ })?.url())
            .toContain("#visited");
          await page.getByRole("button", { name: /Browser HTML fixture/ }).click();
          const html = page.frameLocator('iframe[title="Browser HTML fixture"]');
          await browserExpect(html.getByRole("heading", { name: "Projected HTML" })).toBeVisible();
          expect(
            await page.locator('iframe[title="Browser HTML fixture"]').getAttribute("sandbox"),
          ).toBe("");
          expect(
            await page
              .locator("body")
              .evaluate((body) => [body.dataset.widgetEscape, body.dataset.htmlEscape]),
          ).toEqual([undefined, undefined]);
          for (const { title, payload } of files) {
            await page.getByRole("button", { name: new RegExp(title) }).click();
            await expectFileArtifactLoads(page.locator("main").first(), payload.mimeType);
          }
          for (const { artifact, content, readable } of pdfs) {
            await page.getByRole("button", { name: new RegExp(artifact.title) }).click();
            const shown = page.locator(`[data-artifact-id="${artifact.id}"]`);
            await expectPdfArtifact({ within: shown, page }, readable);
            if (readable) continue;
            const downloading = page.waitForEvent("download");
            await shown.getByRole("button", { name: "Download file" }).click();
            const download = await downloading;
            expect(download.suggestedFilename()).toBe(artifact.payload.name);
            expect(await readFile(await download.path(), "utf8")).toBe(content);
          }
        } finally {
          await browser.close();
        }
      });
    }).pipe(Effect.scoped),
  );
}, 60_000);

it("downloads a widget once for reloads and Cake restarts, and a changed revision anew", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "cake-widget-caching-"))),
        (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
      );
      const storageContext = yield* Layer.build(
        makeArtifactStorageLive(directory).pipe(
          Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
        ),
      );
      const storage = Context.get(storageContext, ArtifactStorage);
      const outputs = makeWidgetBrowserOutputsLive(join(directory, "browser-outputs"));
      const controlled = browserBackendAdapter();
      const lineageId = decodeArtifactLineageId("cached-widget");
      const publish = Effect.fn(function* (revision: number, heading: string) {
        const source = `<h1>${heading}</h1><!-- ${"large ".repeat(20_000)} -->`;
        const compiled = yield* Effect.promise(() =>
          compileInlineWidget("html", source, "artifact"),
        );
        const browser = yield* Effect.flatMap(WidgetBrowserOutputs, (service) =>
          service.retain(compiled),
        ).pipe(Effect.provide(outputs));
        const snapshot = {
          protocol: "cake.artifact/v1" as const,
          id: "cached-widget",
          sessionId: controlled.existingId,
          revision,
          kind: "widget" as const,
          title: "Cached widget",
          payload: {
            language: "html" as const,
            source,
            browser,
            brief: "Fixture",
            generationSessionId: "generated",
          },
          fallback: { markdown: "Widget fallback" },
          interaction: { mode: "present" as const },
        };
        const publication = {
          lineageId,
          expectedLatestRevision: revision - 1,
          snapshot,
          workingDirectory: "/project",
        };
        yield* revision === 1
          ? storage.publishWithLink(publication, {
              lineageId,
              target: { type: "session", sessionId: controlled.existingId },
              selection: { mode: "follow-latest" },
              createdAt: new Date(0).toISOString(),
            })
          : storage.publish(publication);
        return browser.digest;
      });
      /** Each start has a new backend, as after a restart of Cake, over the same files. */
      const start = Effect.fn(function* (port: number) {
        const scope = yield* Scope.make();
        const listener = yield* Effect.gen(function* () {
          const backend = yield* makeNetworkTestBackend({
            adapter: controlled.adapter,
            models: [browserTestModel],
          });
          const widgets = yield* Layer.build(
            makeInlineWidgetsLive({
              publish: publishInlineWidget,
              revoke: revokeInlineWidget,
            }).pipe(
              Layer.provide(
                Layer.mergeAll(
                  outputs,
                  Layer.mock(WidgetPackages, { directory: join(directory, "packages") }),
                  Layer.succeed(ClientConnections, Context.get(backend.context, ClientConnections)),
                ),
              ),
            ),
          );
          return yield* openNetworkListener(
            { port, browserAssetsDirectory: resolve("out/browser") },
            {
              homeDirectory: "/home/test",
              cakeChat: {
                agentDirectory: "/agent",
                location: cakeChatLocations.make({
                  homeDirectory: "/home/test",
                  sessionDirectory: "/chat",
                }),
              },
            },
          ).pipe(
            Effect.provideContext(
              Context.add(
                Context.add(backend.context, ArtifactStorage, storage),
                InlineWidgets,
                Context.get(widgets, InlineWidgets),
              ),
            ),
          );
        }).pipe(Scope.provide(scope));
        assert.equal(listener.address._tag, "InetAddressV4");
        return { port: listener.address.port, stop: Scope.close(scope, Exit.void) };
      });

      const first = yield* publish(1, "First drawing");
      const cake = yield* start(0);
      const browser = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ channel: "chromium-headless-shell" })),
        (value) => Effect.promise(() => value.close()),
      );
      const page = yield* Effect.promise(() => browser.newPage());
      page.setDefaultTimeout(15_000);
      let downloads: string[] = [];
      yield* Effect.promise(async () => {
        const session = await page.context().newCDPSession(page);
        await session.send("Network.enable");
        session.on("Network.responseReceived", ({ response }) => {
          const digest = /\/widget-assets\/output\/([0-9a-f]{64})$/.exec(response.url)?.[1];
          if (digest && !response.fromDiskCache) downloads.push(digest);
        });
      });
      const open = (heading: string) =>
        Effect.promise(async () => {
          downloads = [];
          await page.goto(`http://127.0.0.1:${cake.port}`);
          await page.getByRole("button", { name: "Artifacts", exact: true }).click();
          await page.mouse.move(640, 450);
          await page.getByRole("button", { name: /Cached widget/ }).click();
          await browserExpect(
            page
              .frameLocator('iframe[title="Cached widget"]')
              .getByRole("heading", { name: heading }),
          ).toBeVisible();
          return downloads;
        });
      expect(yield* open("First drawing")).toEqual([first]);
      expect(yield* open("First drawing")).toEqual([]);
      yield* cake.stop;
      const restarted = yield* start(cake.port);
      yield* Effect.addFinalizer(() => restarted.stop);
      expect(yield* open("First drawing")).toEqual([]);
      const second = yield* publish(2, "Second drawing");
      expect(yield* open("Second drawing")).toEqual([second]);
    }).pipe(Effect.scoped),
  );
}, 60_000);
