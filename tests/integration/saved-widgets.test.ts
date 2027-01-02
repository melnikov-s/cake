import { dirname, join } from "node:path";
import { devices, expect as browserExpect, type Page } from "@playwright/test";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { decodeArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import { resolveCakePaths } from "../../src/config/CakePaths";
import { ArtifactStorage } from "../../src/services/storage/ArtifactStorage";
import { restoreSavedWidget, savedWidget, type SavedWidgetName } from "../fixtures/saved-widgets";
import { remoteBrowser } from "./fixtures/remote-browser";

const { defaultBrowserType: _tablet, ...tablet } = devices["iPad Pro 11"];

/** As an earlier Cake left them on disk, each with a count that the user saved. */
const widgets: readonly SavedWidgetName[] = [
  "2026-10-12-react",
  "2026-10-31-html",
  "2027-01-01-react",
];
const turnOf = (index: number) => 299 - index;

const frame = (page: Page, name: string) =>
  page.locator(`iframe[title="${name}"]`).last().contentFrame();

it(
  "opens widgets of earlier versions in a browser, full screen, after a reload and after an update",
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const cake = yield* remoteBrowser({
          earlierAnswer: (turn) => {
            const name = widgets.find((_, index) => turnOf(index) === turn);
            return name ? `![Live](cake://artifact/${name})` : `Earlier answer ${turn}`;
          },
        });
        const { artifacts } = resolveCakePaths({
          env: { CAKE_HOME: dirname(cake.project) },
          piAgentDirectory: dirname(cake.project),
        });
        for (const name of widgets) {
          const { language, source } = savedWidget(name);
          const browser = yield* Effect.promise(() =>
            restoreSavedWidget(join(artifacts, "browser-outputs"), name),
          );
          const lineageId = decodeArtifactLineageId(name);
          yield* Effect.promise(() =>
            cake.request(
              Effect.flatMap(ArtifactStorage, (storage) =>
                storage.publishWithLink(
                  {
                    lineageId,
                    expectedLatestRevision: 0,
                    workingDirectory: cake.project,
                    stagedState: { expectedVersion: 0, value: { count: 4 } },
                    snapshot: {
                      protocol: "cake.artifact/v1",
                      id: name,
                      sessionId: cake.projectChatId,
                      revision: 1,
                      kind: "widget",
                      title: name,
                      payload: { language, source, brief: "Counter", browser },
                      fallback: { markdown: name },
                    },
                  },
                  {
                    lineageId,
                    target: { type: "session", sessionId: cake.projectChatId },
                    selection: { mode: "follow-latest" },
                    createdAt: new Date(0).toISOString(),
                  },
                ),
              ),
            ),
          );
        }
        yield* Effect.promise(async () => {
          const page = await cake.open(tablet);
          const chat = new URL(`/project-chat/${cake.projectChatId.split(":")[1]}`, cake.origin);
          await page.goto(chat.href);
          for (const name of widgets) {
            await page.locator(`iframe[title="${name}"]`).last().scrollIntoViewIfNeeded();
            const widget = frame(page, name);
            await browserExpect(widget.locator("#count")).toHaveText("4");
            await widget.locator("#add").tap();
            await browserExpect(widget.locator("#count")).toHaveText("5");
            // What this page has is today's SDK, also in a widget from before it had `cake`.
            expect(
              await widget.locator("body").evaluate(() => typeof Reflect.get(globalThis, "cake")),
            ).toBe("object");
          }
          const last = widgets.at(-1)!;
          const widget = frame(page, last);
          await browserExpect(widget.locator("#surface")).toHaveText("chat");
          await page
            .getByRole("button", { name: `View ${last} fullscreen` })
            .last()
            .tap();
          await browserExpect(widget.locator("#surface")).toHaveText("fullscreen");
          await widget.locator("#add").tap();
          await browserExpect(widget.locator("#count")).toHaveText("6");

          // A new version of Cake starts while the widget is open.
          await widget.locator("body").evaluate((body) => void (body.dataset.opened = "before"));
          const start = await cake.stop("update");
          await start();
          await browserExpect(async () => {
            await widget.locator("#ask").tap();
            await browserExpect(widget.locator("#answer")).toContainText("{", { timeout: 1_000 });
          }).toPass();
          await widget.locator("#add").tap();
          await browserExpect(widget.locator("#count")).toHaveText("7");
          await browserExpect(widget.locator("body")).toHaveAttribute("data-opened", "before");

          await page.goto(chat.href);
          await page.locator(`iframe[title="${last}"]`).last().scrollIntoViewIfNeeded();
          await browserExpect(frame(page, last).locator("#count")).toHaveText("7");
        });
      }).pipe(Effect.scoped),
    ),
  120_000,
);
