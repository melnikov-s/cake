import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";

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
  const { promise: failedOpen, resolve: failResponse } = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    if (request.url === "/slow-open") openStarted();
    else if (request.url === "/slow-navigation") navigationStarted();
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
