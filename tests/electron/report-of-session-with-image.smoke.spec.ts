import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { windowState } from "../fixtures/window-state";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { openProjectChat } from "./fixtures/workspace-navigation";
import { openBackgroundWork } from "./fixtures/background-work";

const repository = resolve(import.meta.dirname, "../..");
const worker = "Find the uneven toolbar button";
const report =
  "The second button is 2 px lower than the others. Its icon has a bottom margin that the rest do not have.";

test("a Project Chat answers from the report of a session that it gave an image", async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-image-report-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const server = await startFixtureModelServer({
    assistant(body) {
      const { messages } = JSON.parse(body) as { messages: { role: string; content?: unknown }[] };
      if (body.includes("Which button is uneven? Look at the image.")) {
        // The worker has the pixels. The chat, which has the same words in its call, has only the ID.
        if (body.includes("image_url")) return fixtureTextReply(report);
      }
      const asked = JSON.stringify(messages.findLast(({ role }) => role === "user"));
      if (asked.includes(report)) {
        if (JSON.stringify(messages.at(-1)).includes("shown"))
          return fixtureTextReply("It is the second one. Shall I fix it?");
        // The user still discusses the to-do that the session works for.
        const [, todoId] =
          /"todo":\{"id":"([0-9a-f-]+)"/.exec(JSON.stringify(messages).replaceAll("\\", "")) ?? [];
        return fixtureCakeCall("show", { command: "messages.show-result", input: { todoId } });
      }
      const [, input] = /cake-task-input>.*?([0-9a-f]{8}-[0-9a-f-]{27})/.exec(asked) ?? [];
      return messages.at(-1)?.role === "user" && input
        ? fixtureCakeCall("look", {
            command: "sessions.create",
            input: {
              workspacePath: project,
              name: worker,
              initialPrompt: "Which button is uneven? Look at the image.",
              inputRefs: [input],
              resultDelivery: "reply",
            },
          })
        : fixtureTextReply("A session looks at it.");
    },
  });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await Promise.all([
      mkdir(project),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(userData),
      writeFixtureModels(cakeHome, { baseUrl: server.baseUrl }),
    ]);
    const models = join(cakeHome, "pi", "models.json");
    await writeFile(
      models,
      (await readFile(models, "utf8")).replace(/"input":\s*\["text"\]/, '"input":["text","image"]'),
    );
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          ...fixtureDefaultPreset(),
          projects: [
            { path: project, name: "Toolbar", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
        },
      }),
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_USER_DATA: userData,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1100, height: 760 });
    await openProjectChat(page, "Toolbar");
    const composer = page.getByRole("combobox", { name: "Message Project Chat" });
    await composer.evaluate(async (element) => {
      const canvas = new OffscreenCanvas(240, 64);
      const drawing = canvas.getContext("2d")!;
      drawing.fillStyle = "#30343c";
      drawing.fillRect(0, 0, 240, 64);
      drawing.fillStyle = "#8ab4f8";
      for (const [index, top] of [16, 22, 16, 16].entries())
        drawing.fillRect(16 + index * 56, top, 40, 32);
      const clipboardData = new DataTransfer();
      clipboardData.items.add(
        new File([await canvas.convertToBlob()], "toolbar.png", { type: "image/png" }),
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
      );
    });
    await expect(page.getByRole("img", { name: "toolbar.png", exact: true })).toBeVisible();
    await composer.fill("One of these buttons is uneven. Which one?");
    await composer.press("Enter");

    const transcript = page.getByRole("region", { name: "Conversation" }).first();
    await expect(transcript.locator('[data-slot="background-work"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      transcript.getByRole("region", { name: "Message from another session" }),
    ).toHaveCount(0);
    const activity = await openBackgroundWork(page);
    const message = activity.getByRole("region", { name: "Message from another session" });
    await message.getByRole("button", { name: worker, exact: true }).click({ timeout: 30_000 });
    await expect(message.getByText(report)).toBeVisible();
    await expect(transcript.getByText("It is the second one. Shall I fix it?")).toBeVisible();
    // It is the to-do under discussion, so the answer is in the chat and nothing waits for a click.
    await expect(transcript.getByText("It is the second one. Shall I fix it?")).toHaveCount(1);
    await expect(page.getByRole("button", { name: /^Open attention/ })).toHaveCount(0);
    await expect(transcript.getByText(/sent a response|response unavailable/)).toHaveCount(0);
    // The report brings no file with it.
    await expect(message.getByRole("img", { name: "toolbar.png" })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("report.png"), animations: "disabled" });
  } finally {
    await app?.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
