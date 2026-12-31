import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { pointAtWidgetControl } from "./fixtures/inline-widget";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import {
  type Sketch,
  sketchExamples,
  sketchWidget,
  writeSketchTemplate,
} from "../fixtures/sketch-widget";
import { asked, seedPermanentChat } from "../helpers/permanentChat";
import { openArtifactLink } from "./main-harness";

const repositoryRoot = resolve(import.meta.dirname, "../..");
/** The sketch with a library that the user added: it writes the number of strokes as "001". */
const source = `import { format } from "d3-format";\n${sketchWidget.replace(
  "{String(sketch.strokes.length)} saved",
  '{format("03d")(sketch.strokes.length)} saved',
)}`;

test("a skill's template and an added library create independent widgets that outlive both", async () => {
  test.setTimeout(180_000);
  // Keep esbuild's package-ancestor traversal out of the crowded OS temp directory.
  const fixtures = join(repositoryRoot, ".visual-captures/widget-fixtures");
  await mkdir(fixtures, { recursive: true });
  const root = await mkdtemp(join(fixtures, "skill-template-"));
  const cakeHome = join(root, "cake-home");
  const project = join(root, "project");
  const skillDirectory = join(project, ".agents/skills/sketch");
  await mkdir(join(cakeHome, "state"), { recursive: true });
  await writeSketchTemplate(skillDirectory, source);
  await writeFile(
    join(cakeHome, "state/application.json"),
    JSON.stringify({ schemaVersion: 1, projects: [] }),
  );
  await seedPermanentChat(cakeHome, [asked("Sketch a river.", 1)]);
  let app: ElectronApplication | undefined;
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      framePointer: true,
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "Cake Chat", exact: true }).click();
    return page;
  };
  const invoke = async <Result>(command: string, input: Record<string, unknown>) =>
    app!.evaluate(
      async (_electron, request) => {
        const operation = Reflect.get(globalThis, "cakeSmokeInvokeArtifact") as (
          value: typeof request,
        ) => Promise<{ details: { result: Result } }>;
        return (await operation(request)).details.result;
      },
      { sessionId: CAKE_CHAT_SESSION_ID, workingDirectory: project, command, input },
    );
  const packages = (operation: "list" | "install" | "remove", value?: string) =>
    app!.evaluate(
      async (_electron, input) => {
        const manage = Reflect.get(globalThis, "cakeSmokeWidgetPackage") as (
          request: typeof input,
        ) => Promise<{ directory: string; packages: { name: string; version: string }[] }>;
        return manage(input);
      },
      { operation, value },
    );
  const state = (lineageId: string) =>
    invoke<{ version: number; value: Sketch }>("artifacts.state.read", { lineageId });
  try {
    let page = await launch();
    const open = async (id: string, title: string) => {
      const close = page.getByRole("complementary").getByRole("button", { name: /^Close / });
      if (await close.count()) await close.click();
      await openArtifactLink(app!, id);
      const iframe = page
        .getByRole("complementary", { name: title, exact: true })
        .locator(`[data-artifact-id="${id}"] iframe`)
        .first();
      return { iframe, frame: iframe.contentFrame() };
    };
    expect(await invoke("artifacts.list", {})).toMatchObject({ total: 0 });
    expect((await packages("list")).packages).toEqual([]);
    // The user adds a library once. That is no step of an agent's request.
    const installed = await packages("install", "d3-format@3.1.0");
    expect(installed.packages).toEqual([{ name: "d3-format", version: "3.1.0" }]);
    expect(installed.directory.startsWith(cakeHome)).toBe(true);
    await app!.evaluate(
      async (_electron, input) => {
        const prepare = Reflect.get(globalThis, "cakeSmokePrepareWidgetTemplates") as (
          value: typeof input,
        ) => Promise<unknown>;
        await prepare(input);
      },
      {
        sessionId: CAKE_CHAT_SESSION_ID,
        workingDirectory: project,
        skills: [{ name: "sketch", baseDir: skillDirectory }],
      },
    );
    for (const { command, input } of sketchExamples)
      expect(await invoke(command, input)).toMatchObject({
        artifactId: input.id,
        execution: { reusedFrom: "skill:sketch", compiled: false, generated: false },
      });

    let river = await open("river", "River");
    await expect(river.iframe).toHaveAttribute("sandbox", "allow-scripts allow-downloads");
    await expect(river.frame.getByRole("status")).toHaveText("000 saved");
    const sketch = river.frame.getByRole("img", { name: "Sketch" });
    await pointAtWidgetControl(sketch);
    const area = (await sketch.boundingBox())!;
    await page.mouse.move(area.x + 40, area.y + 40);
    await page.mouse.down();
    await page.mouse.move(area.x + 120, area.y + 90, { steps: 4 });
    await page.mouse.up();
    await expect(river.frame.getByRole("status")).toHaveText("001 saved");
    const drawn = (await state("river")).value.strokes;
    expect(drawn).toHaveLength(1);
    // The second sketch runs the same program with its own data.
    const bridge = await open("bridge", "Bridge");
    await expect(bridge.frame.getByRole("heading")).toHaveText("Bridge");
    await expect(bridge.frame.getByRole("status")).toHaveText("000 saved");

    // Both open again without the library and even without the skill.
    expect((await packages("remove", "d3-format")).packages).toEqual([]);
    await rm(skillDirectory, { recursive: true });
    await app!.close();
    page = await launch();
    river = await open("river", "River");
    await expect(river.frame.getByRole("status")).toHaveText("001 saved");

    // The same folder works as a template of Cake's own. A later version of it reaches the sketch.
    await packages("install", "d3-format@3.1.0");
    await writeSketchTemplate(
      join(cakeHome, "widget-templates/sketch"),
      source.replace("} saved<", "} kept<"),
    );
    expect(await invoke("widgets.update-from-template", { lineageId: "river" })).toMatchObject({
      updated: true,
      template: "sketch",
      artifactRevision: 2,
    });
    river = await open("river", "River");
    await expect(river.frame.getByRole("status")).toHaveText("001 kept");
    expect((await state("river")).value).toEqual({ title: "River", strokes: drawn });
    expect(await invoke("widgets.update-from-template", { lineageId: "river" })).toMatchObject({
      updated: false,
    });
    const [{ command, input }] = sketchExamples;
    expect(await invoke(command, { ...input, id: "from-home" })).toMatchObject({
      execution: { reusedFrom: "template:sketch", generated: false },
    });
    expect(
      await app!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((each) => !each.isVisible() && !each.isFocused()),
      ),
    ).toBe(true);
  } finally {
    await app?.close();
    await promisify(execFile)("chmod", ["-R", "u+w", root]);
    await rm(root, { recursive: true, force: true });
  }
});
