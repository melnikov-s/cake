import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import type { BrowserLifetimeFixture } from "./browser-lifetime-fixture";

declare global {
  var browserLifetimeFixture: BrowserLifetimeFixture;
}

async function withBrowserRuntime(
  run: (application: Awaited<ReturnType<typeof electron.launch>>) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), "cake-browser-lifetime-"));
  try {
    const main = join(directory, "main.mjs");
    await build({
      entryPoints: [join(import.meta.dirname, "browser-lifetime-fixture.ts")],
      outfile: main,
      bundle: true,
      platform: "node",
      format: "esm",
      external: ["electron"],
    });
    const application = await electron.launch({
      args: [main, `--user-data-dir=${join(directory, "profile")}`],
    });
    try {
      await application.firstWindow();
      await run(application);
    } finally {
      await application.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("aborted and failed first opens release Chromium without closing an existing page", async () => {
  const { promise: slowOpen, resolve: openStarted } = Promise.withResolvers<void>();
  const { promise: slowNavigation, resolve: navigationStarted } = Promise.withResolvers<void>();
  const { promise: slowReopen, resolve: reopenStarted } = Promise.withResolvers<void>();
  const { promise: failedOpen, resolve: failResponse } = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    if (request.url === "/slow-open") openStarted();
    else if (request.url === "/slow-navigation") navigationStarted();
    else if (request.url === "/slow-reopen") reopenStarted();
    else if (request.url === "/fail") {
      void failedOpen.then(() => response.destroy());
    } else {
      response.setHeader("content-type", "text/html");
      response.end('<input id="draft">');
    }
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Browser fixture did not bind");
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    await withBrowserRuntime(async (application) => {
      const resources = () =>
        application.evaluate(() =>
          browserLifetimeFixture.resourceCounts("keep", "abandoned", "failed"),
        );
      await application.evaluate((_, url) => browserLifetimeFixture.open("keep", url), origin);
      const keptId = await application.evaluate(async ({ webContents }, url) => {
        const page = webContents.getAllWebContents().find((view) => view.getURL() === `${url}/`)!;
        await page.executeJavaScript(`document.querySelector("#draft").value = "unsaved"`);
        return page.id;
      }, origin);
      const baseline = await resources();
      expect(baseline).toMatchObject({ addressable: ["keep"], attached: 1, contents: 1 });
      expect(baseline.rendererPids).toHaveLength(1);

      await application.evaluate(
        (_, url) => browserLifetimeFixture.begin("open", "abandoned", url),
        `${origin}/slow-open`,
      );
      await slowOpen;
      expect(await resources()).toMatchObject({ addressable: ["keep"], attached: 1, contents: 2 });
      expect(await application.evaluate(() => browserLifetimeFixture.abort())).toBe("AbortError");
      await expect.poll(resources).toEqual(baseline);

      await application.evaluate(
        (_, url) => browserLifetimeFixture.begin("open", "failed", url),
        `${origin}/fail`,
      );
      failResponse();
      expect(await application.evaluate(() => browserLifetimeFixture.finish())).toMatch(
        /ERR_EMPTY_RESPONSE/,
      );
      await expect.poll(resources).toEqual(baseline);

      await application.evaluate(
        (_, url) => browserLifetimeFixture.begin("navigate", "keep", url),
        `${origin}/slow-navigation`,
      );
      await slowNavigation;
      expect(await application.evaluate(() => browserLifetimeFixture.abort())).toBe("AbortError");
      await expect.poll(resources).toEqual(baseline);
      await application.evaluate(
        (_, url) => browserLifetimeFixture.begin("open", "keep", url),
        `${origin}/slow-reopen`,
      );
      await slowReopen;
      expect(await application.evaluate(() => browserLifetimeFixture.abort())).toBe("AbortError");
      await expect.poll(resources).toEqual(baseline);
      expect(
        await application.evaluate(
          ({ webContents }, id) =>
            webContents.fromId(id)?.executeJavaScript(`document.querySelector("#draft").value`),
          keptId,
        ),
      ).toBe("unsaved");
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test("blank view churn is bounded and preserves form drafts and pending automation", async () => {
  await withBrowserRuntime(async (application) => {
    const draftUrl = "data:text/html,<input id=draft>";
    await application.evaluate((_, url) => browserLifetimeFixture.open("draft", url), draftUrl);
    const draftId = await application.evaluate(async ({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find((view) => view.getURL() === url)!;
      await contents.executeJavaScript(`document.querySelector("#draft").value = "unsaved"`);
      return contents.id;
    }, draftUrl);
    await application.evaluate(async () => {
      await browserLifetimeFixture.open("automation", "about:blank");
      browserLifetimeFixture.runAutomation("automation");
    });
    const ids = Array.from({ length: 12 }, (_, index) => `blank-${index}`);
    const resources = () =>
      application.evaluate(
        (_, ids) => browserLifetimeFixture.resourceCounts("draft", "automation", ...ids),
        ids,
      );
    const churnCounts: Array<{
      addressable: number;
      attached: number;
      contents: number;
      rendererPids: number;
    }> = [];
    for (const [index, id] of ids.entries()) {
      await application.evaluate((_, id) => browserLifetimeFixture.open(id, "about:blank"), id);
      const warm = ids.slice(Math.max(0, index - 2), index + 1);
      const expectedCount = warm.length + 2;
      expect(await resources()).toMatchObject({
        addressable: ["draft", "automation", ...warm],
        attached: expectedCount,
      });
      // Electron closes WebContents asynchronously after detaching the view.
      await expect.poll(async () => (await resources()).contents).toBe(expectedCount);
      const { addressable, attached, contents, rendererPids } = await resources();
      churnCounts.push({
        addressable: addressable.length,
        attached,
        contents,
        rendererPids: rendererPids.length,
      });
    }
    expect(Math.max(...churnCounts.map((counts) => counts.rendererPids))).toBeLessThanOrEqual(5);
    await test.info().attach("Browser lifetime resource counts", {
      body: JSON.stringify(churnCounts),
      contentType: "application/json",
    });
    expect(
      await application.evaluate(
        ({ webContents }, id) =>
          webContents.fromId(id)?.executeJavaScript(`document.querySelector("#draft").value`),
        draftId,
      ),
    ).toBe("unsaved");
    expect(await application.evaluate(() => browserLifetimeFixture.close("automation"))).toMatch(
      /automation/,
    );
    expect(await application.evaluate(() => browserLifetimeFixture.abort())).toBe("AbortError");

    // Reopen the oldest retired blank rather than following the new startup URL.
    expect(
      await application.evaluate(
        (_, id) => browserLifetimeFixture.open(id, undefined, "data:text/html,replacement"),
        ids[0]!,
      ),
    ).toMatchObject({ url: "about:blank" });
    expect(await application.evaluate(() => browserLifetimeFixture.close("draft"))).toBe("closed");
    await expect.poll(resources).toMatchObject({
      addressable: ["automation", "blank-0", "blank-10", "blank-11"],
      attached: 4,
      contents: 4,
    });
    await application.evaluate(() => browserLifetimeFixture.closeWindow());
    await expect
      .poll(resources)
      .toEqual({ addressable: [], attached: 0, contents: 0, rendererPids: [] });
  });
});
