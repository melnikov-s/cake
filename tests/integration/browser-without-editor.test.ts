import { resolve } from "node:path";
import { it } from "@effect/vitest";
import { devices, expect as browserExpect, webkit } from "@playwright/test";
import { Effect } from "effect";
import { browserBackendAdapter, browserTestModel } from "./fixtures/browser-backend";
import { openBrowserSession, viewTabs } from "./fixtures/browser-navigation";
import { httpsProxy } from "./fixtures/https-proxy";
import { mac, signedInSharing } from "./fixtures/signed-in-sharing";

it.live(
  "an iPad at the desktop's internet address never sees a way into VS Code",
  () =>
    Effect.gen(function* () {
      const proxy = yield* Effect.acquireRelease(
        Effect.promise(() => httpsProxy()),
        (value) => Effect.promise(() => value.close()),
      );
      const controlled = browserBackendAdapter("/project", true);
      // WebKit keeps a secure cookie for a name, not for an address.
      const origin = proxy.origin.replace("127.0.0.1", "localhost");
      const f = yield* signedInSharing({
        origin,
        assets: resolve("out/browser"),
        backend: { adapter: controlled.adapter, models: [browserTestModel] },
      });
      proxy.route(f.port);
      const { sharing } = yield* f.start();
      yield* sharing.configure(f.input);
      const [name = "", value = ""] = (yield* f.signIn(mac)).split("=");
      const browser = yield* Effect.acquireRelease(
        Effect.promise(() => webkit.launch()),
        (opened) => Effect.promise(() => opened.close()),
      );
      yield* Effect.promise(async () => {
        for (const device of ["iPad Pro 11", "iPad Pro 11 landscape"]) {
          const context = await browser.newContext({ ...devices[device], ignoreHTTPSErrors: true });
          context.setDefaultTimeout(15_000);
          await context.addCookies([
            { name, value, domain: "localhost", path: "/", secure: true, httpOnly: true },
          ]);
          // Records a switcher even if it is gone again before anybody could look.
          await context.addInitScript(() => {
            new MutationObserver(() => {
              if (document.querySelector('[aria-label="Conversation workspace"]'))
                document.documentElement.dataset.sawSwitcher = "";
            }).observe(document, { childList: true, subtree: true });
          });
          const page = await context.newPage();
          await page.goto(origin);
          await openBrowserSession(page, controlled.existingId);
          await browserExpect(
            page.locator('[data-slot="workspace"] textarea').first(),
          ).toBeVisible();
          await page.reload();
          await browserExpect(page.locator('[data-slot="workspace"]')).toHaveAttribute(
            "data-session-id",
            controlled.existingId,
          );
          await browserExpect(
            page.locator('[data-slot="workspace"] textarea').first(),
          ).toBeVisible();
          await browserExpect(page.locator("html")).not.toHaveAttribute("data-saw-switcher");
          await browserExpect(page.getByRole("button", { name: /VS Code/ })).toHaveCount(0);
          const bar = page.locator('[data-slot="workspace-native-header"]');
          const actions = page.locator('[data-slot="workspace"]').getByRole("button", {
            name: /changes/i,
          });
          if (device === "iPad Pro 11") {
            // Held upright the row has the tabs, and the chat names itself below it.
            await browserExpect(viewTabs(page)).toBeVisible();
            await browserExpect(bar).not.toContainText("Existing chat");
            await browserExpect(
              page
                .locator('[data-slot="session-pane"]')
                .getByText("Existing chat", { exact: true }),
            ).toBeVisible();
            await browserExpect(actions.first()).toBeVisible();
          } else {
            // The chat's title and buttons take the switcher's row instead of a second one below it.
            await browserExpect(viewTabs(page)).toHaveCount(0);
            await browserExpect(bar.locator('[data-slot="workspace-title"]')).toContainText(
              "Existing chat",
            );
            const buttons = bar.locator('[data-slot="workspace-actions"]');
            await browserExpect(buttons).toBeVisible();
            browserExpect(
              await buttons.evaluate((element) => element.scrollWidth - element.clientWidth),
            ).toBeLessThanOrEqual(0);
            await browserExpect(page.locator('[data-slot="workspace-header"]')).toHaveCount(0);
          }
          await context.close();
        }
      });
    }).pipe(Effect.scoped),
  60_000,
);
