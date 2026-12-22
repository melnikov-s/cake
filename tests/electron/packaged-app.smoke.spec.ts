import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type Page } from "@playwright/test";
import type * as Esbuild from "esbuild";
import type * as NodePty from "node-pty";
import { windowState } from "../fixtures/window-state";
import { installFakeClaude } from "../helpers/fakeClaude";
import { openSettings } from "./fixtures/workspace-navigation";

const source = process.env.CAKE_PACKAGED_APP;
const installedPath = "/usr/bin:/bin:/usr/sbin:/sbin";
const builtin = { id: "cake.packaged-fixture", name: "Packaged fixture", description: "Test" };
/** Stands in for a built-in integration's chunk. Like the Claude Agent SDK, esbuild finds its own
 * files relative to its installed module, so this fails if npm dependencies do not resolve. */
const builtinModule = `
  import { writeFile } from "node:fs/promises";
  import { join } from "node:path";
  import { transform } from "esbuild";
  export default () => ({
    id: "${builtin.id}", name: "${builtin.name}",
    async initialize({ dataDir }) {
      const { code } = await transform("const answer: number = 42", { loader: "ts" });
      await writeFile(join(dataDir, "loaded"), code);
    },
    async open() { throw new Error("Not requested"); },
  });
`;

test("standalone app launches after relocation and manual replacement preserves settings and chats", async () => {
  test.skip(!source, "Set CAKE_PACKAGED_APP to a full distribution build of Cake.app.");
  test.setTimeout(120_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-installed-smoke-"));
  const installed = join(temporaryRoot, "Applications", "Cake.app");
  const userData = join(temporaryRoot, "user-data");
  const cakeHome = join(temporaryRoot, "cake-home");
  const agent = join(temporaryRoot, "pi-agent");
  const project = join(temporaryRoot, "project");
  const sessions = join(
    agent,
    "sessions",
    `--${project.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`,
  );
  const transcript = join(sessions, "existing.jsonl");
  const timestamp = "2026-01-01T00:00:00.000Z";
  const originalChat =
    [
      { type: "session", version: 3, id: "existing-chat", timestamp, cwd: project },
      {
        type: "message",
        id: "user-entry",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Keep this packaged chat." }],
          timestamp: 0,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n";
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
    mkdir(sessions, { recursive: true }),
  ]);
  await writeFile(transcript, originalChat);
  await writeFile(join(agent, "settings.json"), '{"defaultThinkingLevel":"medium"}\n');
  await writeFile(join(userData, "window-state.json"), windowState({ project }));
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        {
          path: project,
          name: "Installed fixture",
          addedAt: new Date(0).toISOString(),
          lastOpenedAt: new Date(0).toISOString(),
        },
      ],
    }),
  );
  const replaceApp = async () => {
    await rm(installed, { recursive: true, force: true });
    await cp(resolve(source!), installed, { recursive: true, verbatimSymlinks: true });
  };
  const builtinPath = join(installed, "Contents/Resources/app/out/main/builtin-fixture.js");
  const loaded = join(cakeHome, "state/integration-data", builtin.id, "loaded");
  const builtinSwitch = async (view: Page) => {
    await openSettings(view);
    await view.getByRole("button", { name: /^Integrations\b/ }).click();
    return view.getByRole("switch", { name: builtin.name, exact: true });
  };
  const launch = (extra: NodeJS.ProcessEnv = {}) =>
    electron.launch({
      executablePath: join(installed, "Contents", "MacOS", "Cake"),
      args: [],
      cwd: temporaryRoot,
      env: {
        ...process.env,
        PATH: installedPath,
        NODE_PATH: "",
        ELECTRON_RENDERER_URL: "",
        ELECTRON_RUN_AS_NODE: "",
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_SMOKE_BUILTIN_INTEGRATIONS: JSON.stringify([{ ...builtin, module: builtinPath }]),
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: agent,
        PI_CODING_AGENT_SESSION_DIR: "",
        ...extra,
      },
    });
  let application: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    await replaceApp();
    const canonical = await realpath(installed);
    for (const entry of await readdir(installed, { recursive: true, withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        expect(
          (await realpath(join(entry.parentPath, entry.name))).startsWith(canonical + sep),
        ).toBe(true);
      }
    }
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", installed]);
    const resources = join(installed, "Contents", "Resources", "app");
    const modules = join(resources, "node_modules");
    for (const resource of [
      "README.md",
      "CHANGELOG.md",
      "docs/extensions.md",
      "examples/extensions/README.md",
    ])
      expect(
        (await readFile(join(modules, "@earendil-works/pi-coding-agent", resource))).length,
      ).toBeGreaterThan(0);
    // Built-in integrations use programs the user installed. Never ship a vendor's own copy.
    const vendored = await readdir(join(modules, "@anthropic-ai")).catch(() => []);
    expect(vendored).toContain("claude-agent-sdk");
    expect(vendored.filter((name) => name.startsWith("claude-agent-sdk-"))).toEqual([]);
    for (const entry of await readdir(modules, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      expect((await stat(file)).size, file).toBeLessThan(100 * 1024 * 1024);
    }
    // Signing must not change model/WASM/resource bytes.
    for (const relative of [
      "out/main/native/FluidAudio_FluidAudio.bundle/luxtts_en_us_lexicon.tsv.zz",
      "out/main/native/silero-vad-unified-256ms-v6.2.1.mlmodelc/weights/weight.bin",
      "out/main/native/speaker/pyannote_segmentation.mlmodelc/weights/weight.bin",
      "out/main/native/speaker/wespeaker_v2.mlmodelc/weights/weight.bin",
      "out/main/native/speaker/separator.mlmodelc/weights/weight.bin",
      "out/main/native/speaker/Separator-NOTICE.txt",
      "node_modules/shiki/dist/onig.wasm",
    ]) {
      const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
      expect(hash(await readFile(join(resources, relative)))).toBe(
        hash(await readFile(resolve(import.meta.dirname, "../..", relative))),
      );
    }
    const dictation = execFileSync(
      join(resources, "out/main/native/cake-dictation"),
      ["--version"],
      { cwd: temporaryRoot, encoding: "utf8" },
    );
    expect(JSON.parse(dictation)).toMatchObject({ protocolVersion: 6, minimumMacOS: "14.0" });
    // Missing optional speech models must yield a protocol error, not a loader/permission failure.
    const speech = spawnSync(join(resources, "out/main/native/cake-speech"), [], {
      cwd: temporaryRoot,
      encoding: "utf8",
    });
    expect(speech.error).toBeUndefined();
    expect(JSON.parse(speech.stdout)).toHaveProperty("error");

    await writeFile(builtinPath, builtinModule);
    application = await launch();
    const page = await application.firstWindow();
    await expect(
      page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
    expect(
      await application.evaluate(({ app, BrowserWindow, Menu }) => ({
        packaged: app.isPackaged,
        path: app.getAppPath(),
        executableSearchPath: process.env.PATH,
        hidden: BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
        updates: Menu.getApplicationMenu()?.items[0]?.submenu?.items.some(
          (item) => item.label === "Check for Updates…" && item.enabled,
        ),
      })),
    ).toMatchObject({
      packaged: true,
      path: await realpath(resources),
      executableSearchPath: installedPath,
      hidden: true,
      updates: true,
    });
    const runtime = await application.evaluate(async ({ app }) => {
      const { createRequire } = process.getBuiltinModule("module");
      const load = createRequire(`${app.getAppPath()}/package.json`);
      const esbuild = load("esbuild") as typeof Esbuild;
      const transformed = await esbuild.transform("const answer: number = 42", { loader: "ts" });
      const pty = load("node-pty") as typeof NodePty;
      const terminal = pty.spawn("/bin/sh", ["-c", "printf packaged-pty"], {
        name: "xterm",
        cols: 80,
        rows: 24,
        cwd: app.getPath("temp"),
      });
      let output = "";
      terminal.onData((data) => {
        output += data;
      });
      await new Promise<void>((done) => terminal.onExit(() => done()));
      return { compiled: transformed.code, terminal: output };
    });
    expect(runtime.compiled).toContain("42");
    expect(runtime.terminal).toBe("packaged-pty");
    const toggle = await builtinSwitch(page);
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(access(loaded)).rejects.toThrow();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(await readFile(loaded, "utf8")).toContain("42");
    await rm(loaded);
    await page.getByRole("button", { name: /^Appearance/ }).click();
    const darkMode = (view: typeof page) =>
      view
        .getByRole("group", { name: "Appearance mode", exact: true })
        .getByRole("button", { name: "Dark", exact: true });
    await darkMode(page).click();
    await expect(darkMode(page)).toHaveAttribute("aria-pressed", "true");
    await application.close();
    application = undefined;
    await replaceApp();
    await writeFile(builtinPath, builtinModule);
    application = await launch();
    const restored = await application.firstWindow();
    // The choice outlives the replaced app, and startup loads what is still on.
    await expect(await builtinSwitch(restored)).toHaveAttribute("aria-checked", "true");
    expect(await readFile(loaded, "utf8")).toContain("42");
    await restored.getByRole("button", { name: /^Appearance/ }).click({ timeout: 30_000 });
    await expect(darkMode(restored)).toHaveAttribute("aria-pressed", "true");
    expect(await readFile(transcript, "utf8")).toBe(originalChat);
    expect(JSON.parse(await readFile(join(agent, "settings.json"), "utf8"))).toMatchObject({
      defaultThinkingLevel: "medium",
    });

    // The shipped Claude integration loads the Agent SDK from the package and drives the
    // program the user installed: a fake one here.
    await application.close();
    application = undefined;
    const fake = installFakeClaude(temporaryRoot);
    application = await launch({ CAKE_SMOKE_BUILTIN_INTEGRATIONS: "", ...fake.env });
    const shipped = await application.firstWindow();
    await openSettings(shipped);
    await shipped.getByRole("button", { name: /^Integrations\b/ }).click();
    const claude = shipped.getByRole("switch", { name: "Claude", exact: true });
    await expect(claude).toHaveAttribute("aria-checked", "false");
    expect(fake.log()).toEqual([]);
    await claude.click();
    await expect(shipped.getByText("Account: Max plan · ada@example.com")).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    await application?.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
