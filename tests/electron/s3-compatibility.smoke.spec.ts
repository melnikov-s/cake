import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { windowState } from "../fixtures/window-state";
import { installLocalModelHttpGuard } from "./main-harness";
import { fixtureDefaultPreset, writeFixtureModels } from "./fixtures/fixture-model";
import { createSessionInProject } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("adapts extension dialogs and reports unsupported widgets", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-s3-smoke-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  const fixturePackage = join(project, "fixture-package");
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(join(project, ".pi"), { recursive: true }),
    mkdir(join(fixturePackage, "extensions"), { recursive: true }),
    mkdir(join(fixturePackage, "cake"), { recursive: true }),
    mkdir(join(fixturePackage, "skills", "desktop-fixture"), { recursive: true }),
    mkdir(join(fixturePackage, "prompts"), { recursive: true }),
  ]);
  await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "system" }));
  await mkdir(join(cakeHome, "state"), { recursive: true });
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
      // The extension runs only once the Session runtime starts with a model (81eb383b).
      ...fixtureDefaultPreset(),
    }),
  );
  // Never prompted: extension commands run without a model request.
  await writeFixtureModels(cakeHome, { baseUrl: "http://127.0.0.1:1/v1" });
  await writeFile(
    join(project, ".pi", "settings.json"),
    JSON.stringify({ packages: ["../fixture-package"] }),
  );
  await writeFile(
    join(fixturePackage, "package.json"),
    JSON.stringify({
      name: "desktop-fixture",
      version: "1.0.0",
      pi: {
        extensions: ["extensions/desktop-fixture.ts"],
        skills: ["skills"],
        prompts: ["prompts"],
      },
      cake: {
        companions: [
          {
            id: "desktop-fixture",
            extension: "extensions/desktop-fixture.ts",
            entry: "cake/desktop-fixture.tsx",
            slot: "composer.above",
            actions: ["increment"],
          },
        ],
      },
    }),
  );
  await writeFile(
    join(fixturePackage, "skills", "desktop-fixture", "SKILL.md"),
    "---\nname: desktop-fixture\ndescription: Desktop fixture skill\n---\nFixture.\n",
  );
  await writeFile(
    join(fixturePackage, "prompts", "desktop-fixture.md"),
    "---\ndescription: Desktop fixture prompt\n---\nFixture.\n",
  );
  await writeFile(
    join(fixturePackage, "cake", "desktop-fixture.tsx"),
    `
export default function DesktopFixture({ state, dispatch, ui }) {
  const { Button, Callout } = ui;
  return <Callout>
    <span>Companion count: {state.count}</span>
    <Button size="sm" onClick={() => dispatch("increment")}>Increment companion</Button>
  </Callout>;
}
`,
  );
  await writeFile(
    join(fixturePackage, "extensions", "desktop-fixture.ts"),
    `
export default function (pi) {
  let count = 1;
  const publish = () => pi.events.emit("cake:companion:state", {
    id: "desktop-fixture",
    state: { count },
  });
  pi.events.on("cake:companion:action", (event) => {
    if (event?.id !== "desktop-fixture" || event.action !== "increment") return;
    count += 1;
    publish();
  });
  pi.on("session_start", publish);
  pi.registerCommand("desktop-fixture", { description: "Exercise Cake desktop UI", async handler(_args, ctx) {
    ctx.ui.notify("Extension connected", "info");
    ctx.ui.setStatus("fixture", "ready");
    ctx.ui.setTitle("Extension workspace");
    ctx.ui.setWidget("fixture", ["unsupported widget line"], { placement: "aboveEditor" });
    ctx.ui.setEditorText("draft from extension");
    ctx.ui.pasteToEditor(" once");
    await ctx.ui.confirm("Desktop extension", "Confirm the compatibility path");
    ctx.ui.setFooter(() => ({ render: () => [], invalidate() {} }));
  } });
}
`,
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
    const rendererErrors: string[] = [];
    page.on("pageerror", (error) => rendererErrors.push(error.message));
    // Launch starts in global Cake Chat (40566199); stage a Project Session explicitly.
    await createSessionInProject(page, /^project(?: |$)/i);
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toBeVisible({
      timeout: 20_000,
    });
    expect(rendererErrors).toEqual([]);
    // Extension commands must not fall through to an inherited model provider.
    await installLocalModelHttpGuard(application, "http://127.0.0.1:1");
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await composer.fill("/desktop-fixture");
    await expect(composer).toHaveValue("/desktop-fixture");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Desktop extension", { exact: true })).toBeVisible();
    await expect(page.getByText("Companion count: 1", { exact: true })).toBeVisible();
    await expect(page.getByText("Extension connected", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(page).toHaveTitle("Extension workspace · Cake");
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toHaveValue(
      "draft from extension once",
    );
    await expect(page.getByRole("status", { name: "Session status" })).toContainText(
      "fixture ready",
    );
    await page.getByRole("button", { name: "Increment companion" }).click();
    await expect(page.getByText("Companion count: 2", { exact: true })).toBeVisible();
    expect(rendererErrors).toEqual([]);
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
