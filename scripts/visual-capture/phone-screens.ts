import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, type Page } from "@playwright/test";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../src/contracts/application/application-data";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { internalInputEntryType } from "../../src/services/pi/runtime/internal-input-projection";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { fixtureAnswer } from "../../tests/fixtures/pi-model";
import { investigatorMarkdown, investigatorOrigin } from "../../tests/fixtures/subagent-report";
import { retainArtifactBrowser, seedArtifact } from "./scenarios";
import {
  browserRail,
  phoneLayoutProblems,
  showWorkspaceTab,
  viewTabs,
} from "../../tests/integration/fixtures/browser-navigation";
import {
  asked,
  replied,
  reported,
  seedPermanentChat,
  toolCalled,
} from "../../tests/helpers/permanentChat";

/** Every main screen of the browser app with realistic content, for a phone-sized viewport. */
export const phoneScreensScenario = {
  name: "browser-phone-screens",
  description:
    "Main screens of the browser app at phone size: chats, navigation, to-dos, dialogs and settings; keyboard shortens the viewport",
  states: [
    "default",
    "cake-chat",
    "project-chat",
    "session-start",
    "session-table",
    "session-paused",
    "session-report",
    "message-links",
    "message-links-hover",
    "answers",
    "answers-sent",
    "work-log",
    "navigation",
    "sessions",
    "todos",
    "todo-open",
    "todo-actions",
    "widgets",
    "model-menu",
    "new-session",
    "project-actions",
    "project-settings",
    "side-chats-menu",
    "terminal",
    "artifacts-menu",
    "settings",
    "settings-providers",
    "settings-menu",
    "settings-appearance",
    "settings-appearance-own",
    "draft",
    "keyboard",
    "workspace-turned",
    "workspace-turned-back",
  ],
} as const;

const projectName = "orchard-web";
const sessionTitle = "Speed up the checkout page";
const linksTitle = "Which session does the ranking change belong to?";
const answersTitle = "Skip products without a price in the export";
const rankingTitle = "Recommend work that only waits for the user first";
const longTitle =
  "Keep the merge queue’s place for a session while its checks run again after a rebase on the newest main branch";
const todoIds = [1, 2, 3, 4].map((index) => `10000000-0000-4000-8000-00000000000${index}`);

const checkoutAnswer = `The slow part is the price lookup. It runs once for every row in the basket, so a basket of 40 items makes 40 requests before the page settles.

## What I changed

1. \`loadPrices\` now takes every product ID at once.
2. The basket keeps the last prices while new ones load, so rows no longer jump.
3. The delivery estimate starts with the page instead of after the prices.

\`\`\`ts
export async function loadPrices(ids: readonly ProductId[], currency: Currency): Promise<ReadonlyMap<ProductId, Price>> {
  const unique = [...new Set(ids)];
  const response = await api.post("/v2/prices/batch", { ids: unique, currency });
  return new Map(response.prices.map((price) => [price.productId, price]));
}
\`\`\`

The change is in \`src/features/checkout/pricing/loadPrices.ts\`, and the old single lookup is gone.`;

const measurementsAnswer = `I measured the page on a mid-range phone with a throttled connection.

| Basket | Requests before | Requests after | Settled before | Settled after | Notes |
| --- | ---: | ---: | ---: | ---: | --- |
| 5 items | 11 | 4 | 1.9 s | 0.8 s | Mostly delivery estimate |
| 20 items | 26 | 4 | 3.7 s | 0.9 s | |
| 40 items | 46 | 4 | 6.2 s | 1.1 s | Hit the browser's connection limit |

The remaining second is the delivery estimate. Do you want me to look at that next, or merge this first?`;

export async function seedPhoneScreens(paths: { cakeHome: string; project: string }) {
  const timestamp = new Date(Date.now() - 3_600_000).toISOString();
  const pi = join(paths.cakeHome, "pi");
  const sessionRoot = join(pi, "sessions");
  const directory = cakeWorkspaceSessionDirectory(paths.project, sessionRoot);
  const otherProjects = ["docs-site", "mobile-app", "infrastructure", "design-system"];
  await Promise.all(
    [directory, paths.project, join(paths.cakeHome, "state")].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  const session = (title: string, entries: ReturnType<typeof asked>[]) => {
    const manager = SessionManager.create(paths.project, directory);
    manager.appendModelChange("orchard", "sonnet-long");
    manager.appendSessionInfo(title);
    for (const { message, origin } of entries) {
      if (origin)
        manager.appendCustomEntry(internalInputEntryType, { timestamp: message.timestamp, origin });
      manager.appendMessage(message);
    }
    return manager.getSessionId();
  };
  const checkoutId = session(sessionTitle, [
    asked(
      "The checkout page takes ages on my phone when the basket is full. Can you find out why and fix it?",
      1,
    ),
    {
      message: {
        ...fixtureAnswer("I’ll look at what the page loads before it settles."),
        timestamp: 2,
      },
    },
    ...toolCalled(
      "read-checkout",
      "read",
      { path: "src/features/checkout/pages/CheckoutPageWithBasketAndDelivery.tsx" },
      "export function CheckoutPageWithBasketAndDelivery() {\n  const basket = useBasket();\n  const prices = basket.items.map((item) => usePrice(item.productId));\n}",
      3,
    ),
    ...toolCalled(
      "run-tests",
      "bash",
      { command: "pnpm vitest run src/features/checkout --reporter=dot" },
      "Test Files  12 passed (12)\n     Tests  148 passed (148)",
      4,
    ),
    replied(checkoutAnswer, 5),
    asked("Nice. How much faster is it, for different basket sizes?", 6),
    replied(measurementsAnswer, 7),
    asked(
      encodeCrossSessionMessage(investigatorMarkdown, {
        version: 1,
        messageId: "10000000-0000-4000-8000-0000000000a1",
        threadId: "10000000-0000-4000-8000-0000000000a1",
        sequence: 1,
        expectsResponse: false,
        resultDelivery: "ignore",
        sender: {
          sessionId: "10000000-0000-4000-8000-0000000000b1",
          title: "Review the batch price lookup and its tests",
          kind: "project-session",
          projectName,
        },
      }),
      8,
    ),
    replied(
      "The review found nothing that blocks this change. One prototype limit is still in the prompt, which is a separate fix.",
      9,
    ),
    asked("Good, keep that separate. What is left before we merge?", 10),
    replied(
      "Two things:\n\n- **Empty baskets.** The batch endpoint rejects an empty list, so I skip the request.\n- **Old app versions.** They still call the single lookup, so the endpoint has to stay for one more release.\n\nBoth are covered by tests. It is ready to merge when you are.",
      11,
    ),
  ]);
  for (const title of [
    "Replace the address autocomplete provider",
    "Keep the basket when a customer signs in on another device",
    "Fix flaky delivery estimate test",
  ])
    session(title, [
      asked("Please take this one.", 1),
      replied("It is ready for your review. All checks pass.", 2),
    ]);

  const short = [
    asked("Please take this one.", 1),
    replied("It is ready for your review. All checks pass.", 2),
  ];
  session(answersTitle, [
    asked("Why did the export fail last night?", 1),
    replied(
      "The export stops at the first row without a price. I can skip those rows and list them at the end. Should I build that? <cake-action>Build the export fix</cake-action> <cake-action>Show me an example first</cake-action>\n\nThe failed file is still there, and nobody has to export again before Monday.",
      2,
    ),
  ]);
  const ranking = `cake://session/${session(rankingTitle, short)}`;
  const long = `cake://session/${session(longTitle, short)}`;
  const linksId = session(linksTitle, [
    asked("Where does the ranking change belong?", 1),
    replied(
      [
        `It’s a small addition to [the session already fixing the ranking](${ranking}). Do you want me to include it? The queue work stays in [${longTitle}](${long}), and it has to land after [Session](${ranking}).`,
        `To-dos work the same way: [the basket one](cake://todo/${todoIds[1]}) needs your choice, and [Replace the address autocomplete provider](cake://todo/${todoIds[2]}) can wait. The numbers are in [what I measured last week](cake://artifact/checkout-measurements) and [Checkout measurements](cake://artifact/checkout-measurements).`,
        `- **Next:** **[the session already fixing the ranking](${ranking})**\n- **Later:** **[${rankingTitle}](${ranking})**`,
        `| Work | Where |\n| --- | --- |\n| Ranking | [the session already fixing the ranking](${ranking}) |\n| Queue | [${longTitle}](${long}) |`,
      ].join("\n\n"),
      2,
    ),
  ]);
  await seedArtifact(
    paths,
    {
      protocol: "cake.artifact/v1",
      id: "checkout-measurements",
      sessionId: linksId,
      revision: 1,
      kind: "markdown",
      title: "Checkout measurements",
      payload: { markdown: "# Checkout measurements" },
      fallback: { markdown: "Checkout measurements" },
    },
    timestamp,
  );

  for (const [id, title] of [
    ["release-checklist", "Release checklist"],
    ["request-timeline", "Requests before and after"],
  ] as const) {
    const source = `<main style="padding:16px;font:16px system-ui"><h1>${title}</h1><p>Thursday’s release</p></main>`;
    await seedArtifact(
      paths,
      {
        protocol: "cake.artifact/v1",
        id,
        sessionId: checkoutId,
        revision: 1,
        kind: "widget",
        title,
        payload: {
          language: "html",
          source,
          brief: title,
          generationSessionId: "fixture",
          browser: await retainArtifactBrowser(paths, "html", source),
        },
        fallback: { markdown: title },
        interaction: { mode: "present" },
      },
      timestamp,
    );
  }

  await seedPermanentChat(
    paths.cakeHome,
    [
      asked("What needs me today?", 1, { topic: "Today" }),
      replied(
        "Three things are waiting:\n\n1. **orchard-web:** the faster checkout is ready to merge.\n2. **docs-site:** the new navigation needs your choice between two layouts.\n3. **infrastructure:** the certificate renewal runs tonight. Nothing to do unless it fails.",
        2,
      ),
      asked("Ask the checkout session to merge once the tests pass.", 3),
      replied(
        "Done. It will merge when the last test run finishes, and I’ll tell you here if something fails.",
        4,
      ),
    ],
    { home: paths.cakeHome },
  );
  await seedPermanentChat(
    paths.cakeHome,
    [
      asked("The checkout page is slow with a full basket. Can someone look at it?", 1, {
        todoId: todoIds[0],
      }),
      replied(
        "I started a session for it. The first finding: prices load one row at a time, so a big basket makes dozens of requests.",
        2,
      ),
      asked("Also, customers lose their basket when they sign in on another device.", 3, {
        todoId: todoIds[1],
      }),
      replied(
        "That comes from the basket being tied to the browser. I’ll propose how to merge two baskets before anything changes.",
        4,
      ),
      reported(
        `Background subagent complete: ${investigatorOrigin.task}\n\n${investigatorMarkdown}`,
        5,
        investigatorOrigin as never,
      ),
      asked("Which release does the faster checkout go into?", 6, { topic: "Release plan" }),
      replied(
        `The next one, on Thursday. The work is in [${sessionTitle}](cake://session/${checkoutId}), and the change is limited to \`src/features/checkout\`.`,
        7,
      ),
    ],
    { project: paths.project, home: paths.cakeHome },
  );

  const todo = (index: number, title: string, description: string, rest: object = {}) => ({
    id: todoIds[index]!,
    title,
    description,
    status: "",
    state: "open" as const,
    revision: 0,
    createdAt: timestamp,
    associations: [],
    ...rest,
  });
  const model = (id: string, name: string, reasoning = true) => ({
    id,
    name,
    reasoning,
    input: ["text"],
    cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 8192,
  });
  await Promise.all([
    writeFile(join(pi, "auth.json"), "{}"),
    writeFile(
      join(pi, "settings.json"),
      JSON.stringify({ defaultProvider: "orchard", defaultModel: "sonnet-long" }),
    ),
    writeFile(
      join(pi, "models.json"),
      JSON.stringify({
        providers: {
          orchard: {
            name: "Orchard gateway",
            baseUrl: "http://127.0.0.1:9/v1",
            apiKey: "fixture-only",
            api: "openai-completions",
            models: [
              model("sonnet-long", "Claude Sonnet 5 Extended"),
              model("opus", "Claude Opus 5.6"),
              model("gpt-astra", "GPT-6.3 Astra"),
              model("gpt-mini", "GPT-6.3 Mini", false),
              model("local-coder", "Local Coder 32B Instruct", false),
            ],
          },
        },
      }),
    ),
    writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 10,
        data: {
          ...defaultApplicationState(),
          // Only a mouse can reveal a hidden toolbar; touch screens must ignore this choice.
          leftToolbar: { autoHide: true, layout: "full", previousLayout: "dynamic" },
          projects: [
            {
              path: paths.project,
              name: projectName,
              addedAt: timestamp,
              lastOpenedAt: timestamp,
              settings: defaultProjectSettings(),
              todos: {
                ...emptyProjectTodos(),
                items: [
                  todo(
                    0,
                    "Speed up the checkout page for large baskets",
                    "The page now settles in about a second with 40 items. It is ready to merge.",
                    {
                      associations: [
                        { kind: "session", sessionId: checkoutId, title: sessionTitle },
                      ],
                      needsAttention: true,
                      attentionReason: "Approve the merge",
                    },
                  ),
                  todo(
                    1,
                    "Keep the basket when a customer signs in on another device",
                    "Two baskets have to become one. The proposal compares three ways to do that.",
                  ),
                  todo(
                    2,
                    "Replace the address autocomplete provider",
                    "The current contract ends in March.",
                  ),
                  todo(3, "Remove the old price lookup", "", { state: "done" }),
                ],
              },
            },
            ...otherProjects.map((name) => ({
              path: join(paths.project, "..", name),
              name,
              addedAt: timestamp,
              lastOpenedAt: timestamp,
              settings: defaultProjectSettings(),
              todos: emptyProjectTodos(),
            })),
          ],
        },
      }),
    ),
    ...otherProjects.map((name) => mkdir(join(paths.project, "..", name), { recursive: true })),
  ]);
}

export async function preparePhoneScreen(page: Page, state: string) {
  page.setDefaultTimeout(20_000);
  const composer = page.locator('[data-slot="workspace"] textarea').first();
  const toggle = page.locator('[data-slot="shell-workspace-toggle"]');
  const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
  const openWorkspace = (tab: RegExp) => showWorkspaceTab(page, tab);
  const openProjectChat = async () => {
    await (
      await browserRail(page)
    )
      .getByRole("button", { name: `Open Project Chat for ${projectName}`, exact: true })
      .click();
    await expect(page.getByText(/^The next one, on Thursday/)).toBeVisible();
  };
  const openSession = async () => {
    await openProjectChat();
    await openWorkspace(/^Project Sessions,/);
    await workspace.locator(".session-item").filter({ hasText: sessionTitle }).first().click();
    await expect(page.getByText(/ready to merge when you are/)).toBeVisible();
    // Side by side the session list stays; where it covers the chat, choosing a row closes it.
    await expect(composer).toBeVisible();
  };
  const scrollTo = async (text: string | RegExp, offset = 90) => {
    const transcript = page.locator(".transcript").first();
    // Rows are virtualized: page up until the target exists.
    await expect
      .poll(async () => {
        const target = transcript.getByText(text).first();
        if (await target.count()) {
          const moved = await target.evaluate((element, offset) => {
            const scroller = element.closest(".transcript")!;
            const delta =
              element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - offset;
            scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
            scroller.scrollTop += delta;
            return Math.abs(delta);
          }, offset);
          return moved < 3 || (await transcript.evaluate((element) => element.scrollTop < 1));
        }
        await transcript.evaluate((element) => {
          element.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
          element.scrollTop -= 400;
        });
        return false;
      })
      .toBe(true);
  };

  await expect(composer).toBeVisible();
  await expect(page.getByText(/^Done. It will merge when/)).toBeVisible();
  if (state === "project-chat") await openProjectChat();
  else if (state === "default") await openSession();
  else if (state === "session-start") {
    await openSession();
    await scrollTo(/^The checkout page takes ages/);
  } else if (state === "session-table") {
    await openSession();
    await scrollTo(/^I measured the page/);
  } else if (state === "session-paused") {
    await openSession();
    await scrollTo(/^What I changed/);
    await expect(page.getByRole("button", { name: "Scroll to bottom", exact: true })).toBeVisible();
  } else if (state === "session-report") {
    await openSession();
    await scrollTo("Review the batch price lookup and its tests", 30);
  } else if (state.startsWith("message-links")) {
    await openProjectChat();
    await openWorkspace(/^Project Sessions,/);
    await workspace.locator(".session-item").filter({ hasText: linksTitle }).first().click();
    const link = page
      .getByRole("link", { name: /the session already fixing the ranking$/ })
      .first();
    await expect(link).toBeVisible();
    await expect(composer).toBeVisible();
    await scrollTo(/^It’s a small addition to/, 60);
    if (state === "message-links-hover") {
      await link.hover();
      await expect(page.getByRole("tooltip")).toBeVisible();
    }
  } else if (state === "answers" || state === "answers-sent") {
    await openProjectChat();
    await openWorkspace(/^Project Sessions,/);
    await workspace.locator(".session-item").filter({ hasText: answersTitle }).first().click();
    const answer = page.getByRole("button", { name: "Build the export fix", exact: true });
    await expect(answer).toBeVisible();
    await expect(composer).toBeVisible();
    if (state === "answers-sent") {
      await answer.click();
      await expect(page.getByRole("link", { name: /^Go to the question/ })).toBeVisible();
    }
  } else if (state === "work-log") {
    await openSession();
    await scrollTo("Work log");
    await page.locator(".transcript").getByText("Work log", { exact: true }).first().click();
  } else if (state === "navigation") await browserRail(page);
  else if (state === "sessions") {
    await openProjectChat();
    await openWorkspace(/^Project Sessions,/);
    await expect(workspace.locator(".session-item").first()).toBeVisible();
  } else if (["todos", "todo-open", "todo-actions"].includes(state)) {
    await openProjectChat();
    await openWorkspace(/^To-dos /);
    const row = workspace.getByRole("button", {
      name: "Speed up the checkout page for large baskets",
      exact: true,
    });
    await expect(row).toBeVisible();
    if (state === "todo-open") await row.click();
    if (state === "todo-actions")
      await workspace.getByRole("button", { name: /^More actions: Speed up/ }).click();
  } else if (state === "widgets") {
    await openProjectChat();
    await openWorkspace(/^Widgets$/);
    await expect(workspace.getByRole("region", { name: "Widgets", exact: true })).toBeVisible();
  } else if (state.startsWith("workspace-turned")) {
    // Closed in this orientation and open in the other one, on a page that is really turned.
    const upright = page.viewportSize()!;
    const turned = { width: upright.height, height: upright.width };
    await openProjectChat();
    // A touch screen held upright starts with its Chat tab.
    if (!(await viewTabs(page).isVisible())) await toggle.click();
    await expect(workspace).toHaveCount(0);
    // What each frame shows, so that a frame with the other state fails.
    await page.evaluate(() => {
      const frames: string[] = [];
      // WebKit has the new size some time before it lays the page out for it and sends `resize`.
      let laidOut = innerWidth;
      addEventListener("resize", () => (laidOut = innerWidth), { capture: true });
      const record = () => {
        const orientation = innerHeight >= innerWidth ? "vertical" : "horizontal";
        const open = document.querySelector("#workspace-navigator") !== null;
        if (laidOut === innerWidth) frames.push(`${orientation} ${open ? "open" : "closed"}`);
        requestAnimationFrame(() => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = record;
          port2.postMessage(undefined);
        });
      };
      Object.assign(window, { workspaceFrames: frames });
      record();
    });
    await page.setViewportSize(turned);
    await expect(workspace).toBeVisible();
    if (state === "workspace-turned-back") {
      await page.setViewportSize(upright);
      await expect(workspace).toHaveCount(0);
    }
    const seen = await page.evaluate(() => [
      ...new Set((window as unknown as { workspaceFrames: string[] }).workspaceFrames),
    ]);
    const first = upright.height >= upright.width ? "vertical" : "horizontal";
    const other = first === "vertical" ? "horizontal" : "vertical";
    expect(seen).toEqual([`${first} closed`, `${other} open`]);
    if (state === "workspace-turned-back") {
      // A new tab has none of this tab's state, like a Home Screen app after it was closed.
      const tab = await page.context().newPage();
      await tab.goto(page.url());
      await expect(
        tab.locator('[data-slot="shell-workspace-toggle"]').or(viewTabs(tab)),
      ).toBeVisible();
      await expect(tab.locator("#workspace-navigator")).toHaveCount(0);
      await tab.setViewportSize(turned);
      await expect(tab.locator("#workspace-navigator")).toBeVisible();
      await tab.close();
    }
  } else if (state === "model-menu") {
    await openSession();
    await page.getByRole("button", { name: "Model configuration", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  } else if (state === "new-session") {
    await (
      await browserRail(page)
    )
      .getByRole("button", { name: "New session", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
  } else if (state === "project-settings" || state === "project-actions") {
    await (
      await browserRail(page)
    )
      .getByRole("button", { name: `Actions for ${projectName}`, exact: true })
      .click();
    const actions = page.getByRole("dialog", { name: "Project actions" });
    await expect(actions).toBeVisible();
    if (state === "project-settings") {
      await actions.getByRole("button", { name: "Project Settings…", exact: true }).click();
      await expect(actions).toHaveCount(0);
      await expect(page.getByRole("dialog")).toBeVisible();
    }
  } else if (state === "side-chats-menu") {
    await openSession();
    await page.getByRole("button", { name: "Side chats", exact: true }).click();
  } else if (state === "terminal") {
    await openSession();
    await page.getByRole("button", { name: "Terminal", exact: true }).click();
    await expect(page.getByRole("region", { name: "Terminal", exact: true })).toBeVisible();
  } else if (state === "artifacts-menu") {
    await openSession();
    await page
      .getByRole("button", { name: /artifacts/i })
      .first()
      .click();
  } else if (state.startsWith("settings")) {
    await (await browserRail(page)).getByRole("button", { name: "Settings", exact: true }).click();
    const section = page.getByRole("combobox", { name: "Settings section" });
    if (state === "settings-providers" && (await section.isVisible()))
      await section.selectOption("providers");
    if (state === "settings-menu") {
      // Screenshots leave out the system's own menu, so the page draws the open one here.
      await page.addStyleTag({
        content: "select, ::picker(select) { appearance: base-select; }",
      });
      await section.click();
      await expect(section.getByRole("option", { name: "Appearance" })).toBeVisible();
    }
    if (state === "settings-appearance-own") {
      await section.selectOption("appearance");
      await page.getByRole("button", { name: "Dark", exact: true }).click();
      await expect(page.getByRole("button", { name: "Use Cake's setting for mode" })).toBeVisible();
    }
    if (state === "settings-appearance") {
      if (await section.isVisible()) await section.selectOption("appearance");
      else await page.getByRole("button", { name: "Appearance", exact: true }).click();
      await page.getByText("Left toolbar", { exact: true }).scrollIntoViewIfNeeded();
    }
    await expect(page.getByRole("button", { name: "Back to chat", exact: true })).toBeVisible();
  } else if (["draft", "keyboard"].includes(state)) {
    await openSession();
    await composer.fill(
      "Merge it, but keep the old endpoint for one more release.\nAlso write down which app versions still call it.",
    );
    await composer.focus();
    if (state === "keyboard") {
      // Space left above an iPhone keyboard and its suggestion bar; not a real OS keyboard.
      const viewport = page.viewportSize()!;
      // iOS keeps the layout viewport's height, which is how the app knows about the keyboard.
      await page.evaluate((height) => {
        Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
      }, viewport.height);
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.width > viewport.height ? 320 : viewport.height - 336,
      });
      await expect(composer).toBeFocused();
    }
  }
  await page.waitForFunction(() => document.fonts.status === "loaded");
  await page.waitForTimeout(400);
  if (process.env.CAKE_VISUAL_PHONE_AUDIT)
    console.log(`${state}: ${(await phoneLayoutProblems(page)).join("; ") || "no problems"}`);
}
