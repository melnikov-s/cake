import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { windowState } from "../fixtures/window-state";
import { verifyInlineActivity } from "./fixtures/activity-disclosure";
import { createSessionInProject, showSessions } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

function chunk(delta: object, finishReason: string | null = null) {
  return `data: ${JSON.stringify({
    id: "child-activity-fixture",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

test("delegated family children show working but never unread activity on rows or the project rail", async () => {
  test.setTimeout(60_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-child-activity-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  let childResponse: ServerResponse | undefined;
  let subagentResponse: ServerResponse | undefined;
  let subagentStarted = false;
  let workerRequests = 0;
  let firstRequest = true;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (data) => {
      body += data;
    });
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (firstRequest) {
        firstRequest = false;
        response.end(
          chunk({
            tool_calls: [
              {
                index: 0,
                id: "create-background-child",
                type: "function",
                function: {
                  name: "cake",
                  arguments: JSON.stringify({
                    command: "sessions.create-child",
                    input: {
                      title: "Background worker",
                      assignment: { description: "Child activity", body: "Child activity fixture" },
                    },
                  }),
                },
              },
            ],
          }) +
            chunk({}, "tool_calls") +
            "data: [DONE]\n\n",
        );
      } else if (
        JSON.parse(body).tools?.some(
          (tool: { function: { name: string } }) => tool.function.name === "message_parent",
        )
      ) {
        workerRequests++;
        subagentResponse = response;
        if (JSON.stringify(JSON.parse(body).messages).includes("Check worker queue behavior"))
          response.end(
            chunk({ content: "Worker follow-up consumed." }) +
              chunk({}, "stop") +
              "data: [DONE]\n\n",
          );
        else response.write(chunk({ content: "Inspecting shared UI components." }));
      } else if (
        !JSON.parse(body).messages.some((message: { role: string }) => message.role === "tool")
      ) {
        childResponse = response;
        response.write(chunk({ content: "Working on the child assignment." }));
      } else if (!subagentStarted) {
        subagentStarted = true;
        response.end(
          chunk({
            tool_calls: [
              {
                index: 0,
                id: "create-private-subagent",
                type: "function",
                function: {
                  name: "cake",
                  arguments: JSON.stringify({
                    command: "subagents.start",
                    input: { task: "Subagent activity fixture" },
                  }),
                },
              },
            ],
          }) +
            chunk({}, "tool_calls") +
            "data: [DONE]\n\n",
        );
      } else {
        response.end(
          chunk({ content: "Child and subagent launched." }) +
            chunk({}, "stop") +
            "data: [DONE]\n\n",
        );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(join(cakeHome, "pi"), { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
  ]);
  await writeFile(
    join(cakeHome, "pi", "models.json"),
    JSON.stringify({
      providers: {
        "activity-provider": {
          name: "Activity provider",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          apiKey: "fixture",
          api: "openai-completions",
          models: [
            {
              id: "fixture-model",
              name: "Activity fixture",
              reasoning: false,
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128000,
              maxTokens: 1024,
            },
          ],
        },
      },
    }),
  );
  await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        {
          path: project,
          name: "project",
          addedAt: new Date(0).toISOString(),
          lastOpenedAt: new Date(0).toISOString(),
        },
      ],
    }),
  );
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const page = await application.firstWindow();
    // Launch starts in global Cake Chat; stage a new Session in the Project explicitly.
    await createSessionInProject(page, /^project(?: |$)/i);
    await page.getByRole("button", { name: "Model configuration" }).click({ timeout: 20_000 });
    await page.getByLabel("Search presets and models").fill("Activity fixture");
    await page
      .getByRole("button", { name: /Activity fixture/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await composer.click();
    await expect(composer).toBeFocused();
    await page.keyboard.type("Launch a background worker");
    await expect(composer).toHaveValue("Launch a background worker");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    const parentId = await page
      .locator('[data-slot="session-pane"]')
      .getAttribute("data-session-id");
    await page.keyboard.press("Enter");
    await expect.poll(() => Boolean(childResponse)).toBe(true);
    const activity = page
      .locator('[data-slot="composer-dock"]')
      .getByRole("button", { name: "Activity · 2 running" });
    // Prove the child hydrated without relying on opening the Sessions catalog.
    await expect(activity).toBeVisible();
    await expect(page.getByText("Could not load delegated session", { exact: true })).toHaveCount(
      0,
    );
    await showSessions(page);
    const childRow = page
      .locator(`.session-item:not([data-session-id="${parentId}"])`)
      .filter({ hasText: "Background worker" });
    await expect(childRow).toHaveCount(1);
    await expect(childRow.locator('[aria-label="Running"]')).toBeVisible();
    await expect(page.locator('[data-slot="session-pane"]')).toHaveCount(1);
    await expect(page.locator('[data-slot="session-pane"]')).toHaveAttribute(
      "data-session-id",
      parentId!,
    );

    for (const width of [1280, 900]) {
      await application.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0]!.setContentSize(width, 800);
      }, width);
      await expect
        .poll(() =>
          activity.evaluate((element) => {
            const strip = element.closest("h2")!.parentElement!.getBoundingClientRect();
            const dock = element.closest('[data-slot="composer-dock"]')!;
            const input = dock.querySelector("form")!.getBoundingClientRect();
            const chat = element.closest('[data-slot="chat"]')!;
            return (
              Math.abs(strip.bottom - input.top) < 5 &&
              Math.abs(strip.top - element.closest("section")!.getBoundingClientRect().top) < 2 &&
              // The cap insets the strip by its 1px border plus 6px padding (c7c99e7f).
              Math.abs(strip.left - input.left - 7) < 2 &&
              Math.abs(input.right - strip.right - 7) < 2 &&
              parseFloat((chat as HTMLElement).style.getPropertyValue("--composer-dock-height")) >=
                chat.getBoundingClientRect().bottom - strip.top - 2
            );
          }),
        )
        .toBe(true);
    }
    const activityMenu = await verifyInlineActivity(activity, composer, "project");
    await page.mouse.move(1, 1);
    await page.locator('[data-slot="composer-dock"]').screenshot({
      path: test.info().outputPath("running-composer-activity.png"),
    });
    await expect(
      activityMenu.getByRole("button", { name: "Open session: Background worker" }),
    ).toBeVisible();
    await expect(activityMenu.getByRole("heading")).toHaveCount(0);
    await expect(
      activityMenu.getByRole("button", { name: /^(Open session|Inspect subagent):/ }),
    ).toHaveCount(2);
    for (const row of await activityMenu
      .getByRole("button", { name: /^(Open session|Inspect subagent):/ })
      .all()) {
      const rowBounds = (await row.boundingBox())!;
      const dotBounds = (await row.locator(".bg-accent").boundingBox())!;
      expect(rowBounds.x + rowBounds.width - dotBounds.x - dotBounds.width).toBeLessThan(14);
    }
    await expect(
      activityMenu.getByRole("img", { name: "Project Session", exact: true }),
    ).toBeVisible();
    await expect(
      activityMenu.getByRole("img", { name: "Temporary subagent", exact: true }),
    ).toBeVisible();
    await expect(
      activityMenu.getByRole("button", { name: "Open session: Background worker" }),
    ).toHaveAttribute("aria-description", /Project Session · Running/);
    await activityMenu.press("Escape");
    await expect(activityMenu).toHaveCount(0);
    await expect(activity).toBeFocused();
    await activity.click();
    await activityMenu
      .getByRole("button", { name: "Inspect subagent: Subagent activity fixture" })
      .click();
    // Subagents open as the focused secondary conversation, not a side panel.
    const subagentPanel = page.getByRole("region", { name: "Subagent", exact: true });
    await expect(subagentPanel).toContainText("Inspecting shared UI components.");
    await expect.poll(() => Boolean(subagentResponse)).toBe(true);
    const workerComposer = subagentPanel.getByRole("combobox", { name: "Message subagent" });
    await workerComposer.click();
    await expect(workerComposer).toBeFocused();
    await page.keyboard.type("Check worker queue behavior");
    await expect(workerComposer).toHaveValue("Check worker queue behavior");
    await expect(subagentPanel.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await page.keyboard.press("Enter");
    await expect(workerComposer).toHaveValue("");
    const workerQueue = subagentPanel.getByRole("list", { name: "Queued prompts" });
    await expect(workerQueue.getByRole("group", { name: "Queued", exact: true })).toContainText(
      "Check worker queue behavior",
    );
    expect(workerRequests).toBe(1);
    // Empty Enter promotes only this queued follow-up, then explicitly stops/sends it.
    await workerComposer.press("Enter");
    await expect(workerQueue.getByRole("group", { name: "Steering", exact: true })).toContainText(
      "Check worker queue behavior",
    );
    await workerComposer.press("Enter");
    await expect(subagentPanel).toContainText("Worker follow-up consumed.");
    await expect(workerQueue).toHaveCount(0);
    expect(workerRequests).toBe(2);
    // A narrow pane shows the inspected chat in place of the parent conversation.
    await page.getByRole("button", { name: "Back to source conversation", exact: true }).click();
    await expect(page.getByRole("button", { name: "Activity · 1 running" })).toBeVisible();

    // Family disclosure lives on the Sessions navigator row around the session item.
    const parentRow = page.locator(
      `[data-slot="conversation-navigator-row"][data-session-id="${parentId}"]`,
    );
    await expect(parentRow.locator("time")).toHaveText("Children are working");
    await expect(childRow.locator("time")).toHaveText(/^Working/);
    await parentRow.getByRole("button", { name: /^Collapse / }).click();
    await expect(parentRow.locator("time")).toHaveText("Children are working");
    await expect(parentRow.locator('[aria-label="Running"]')).toBeVisible();
    await parentRow.getByRole("button", { name: /^Expand / }).click();
    await expect(parentRow.locator("time")).toHaveText("Children are working");
    await expect(childRow.locator("time")).toHaveText(/^Working/);

    // The focused Project stays expanded and shows inherited status at both widths.
    const projectHeader = page
      .locator('[data-slot="conversation-navigator-row"][data-relationship="home"]')
      .filter({ has: page.getByRole("button", { name: "project", exact: true }) });
    const projectStatus = projectHeader.locator('[data-slot="own-activity"]');
    const parentPane = page.locator('[data-slot="session-pane"]');
    for (const width of [1280, 900]) {
      await application.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0]!.setContentSize(width, 800);
      }, width);
      for (const theme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect(childRow.getByRole("img", { name: "Running" })).toBeVisible();
        const childStatusBox = (await childRow
          .locator('[data-slot="own-activity"]')
          .boundingBox())!;
        await expect(projectHeader.getByRole("button", { name: "Collapse project" })).toHaveCount(
          0,
        );
        await expect(projectHeader.getByRole("switch")).toHaveCount(0);
        await expect(
          projectStatus.getByRole("img", { name: "Running", exact: true }),
        ).toBeVisible();
        await expect(projectStatus).toHaveCSS("opacity", "1");
        const statusBox = (await projectStatus.boundingBox())!;
        expect(statusBox.width).toBe(childStatusBox.width);
        await expect(parentPane).toHaveAttribute("data-session-id", parentId!);
      }
    }

    const projectRailButton = page.getByRole("button", { name: "Open Project Chat for project" });
    await expect(
      projectRailButton.getByRole("img", { name: "Work running in project" }),
    ).toBeVisible();
    await page.mouse.move(450, 480);
    await page.screenshot({ path: test.info().outputPath("delegate-running-row-and-rail.png") });

    // Inspect the real native menu without opening an OS popup in the hidden test window.
    await application.evaluate(({ Menu }) => {
      const build = Menu.buildFromTemplate.bind(Menu);
      const captured = Menu as typeof Menu & { sessionMenuLabels: string[] };
      captured.sessionMenuLabels = [];
      Menu.buildFromTemplate = (template) => {
        const menu = build(template);
        menu.popup = (options) => {
          captured.sessionMenuLabels = menu.items.map((item) => item.label);
          options.callback?.();
        };
        return menu;
      };
    });
    const sessionMenu = async () => {
      await application.evaluate(({ Menu }) => {
        (Menu as typeof Menu & { sessionMenuLabels: string[] }).sessionMenuLabels = [];
      });
      await childRow.locator(".session-row").click({ button: "right" });
      await expect
        .poll(() =>
          application.evaluate(
            ({ Menu }) => (Menu as typeof Menu & { sessionMenuLabels: string[] }).sessionMenuLabels,
          ),
        )
        .toContain("Rename");
      return application.evaluate(
        ({ Menu }) => (Menu as typeof Menu & { sessionMenuLabels: string[] }).sessionMenuLabels,
      );
    };
    expect(await sessionMenu()).not.toContain("Mark as Unread");

    childResponse!.end(chunk({}, "stop") + "data: [DONE]\n\n");
    await expect(childRow.locator('[aria-label="Running"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Activity ·/ })).toHaveCount(0);
    await expect(
      projectRailButton.getByRole("img", { name: "Work running in project" }),
    ).toHaveCount(0);
    await expect(childRow.locator('[data-slot="own-activity"]')).toHaveAttribute(
      "aria-label",
      "Idle",
    );
    await expect(projectRailButton.getByRole("img")).toHaveCount(0);
    await page.mouse.move(450, 480);
    await page.screenshot({ path: test.info().outputPath("delegate-settled-row-and-rail.png") });
    expect(await sessionMenu()).not.toContain("Mark as Unread");

    await childRow.locator(".session-row").click();
    await expect(parentPane).toHaveAttribute(
      "data-session-id",
      (await childRow.getAttribute("data-session-id"))!,
    );
    await expect(childRow.locator('[aria-label="Ready, unread"]')).toHaveCount(0);
    await page.locator(`.session-item[data-session-id="${parentId}"] .session-row`).click();
    await expect(parentPane).toHaveAttribute("data-session-id", parentId!);
    await expect(childRow.locator('[aria-label="Ready, unread"]')).toHaveCount(0);
    expect(await sessionMenu()).not.toContain("Mark as Unread");
  } finally {
    await application.close();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
