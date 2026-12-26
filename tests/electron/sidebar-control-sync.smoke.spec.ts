import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { emitRendererEvent } from "./main-harness";
import { windowState } from "../fixtures/window-state";
import { showSessions } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("a native-control draft remains in the paginated Sessions accessory when activated", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-sidebar-control-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionRoot = join(cakeHome, "pi", "sessions");
  const projectSessions = cakeWorkspaceSessionDirectory(project, sessionRoot);
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
    mkdir(projectSessions, { recursive: true }),
  ]);
  await Promise.all(
    Array.from({ length: 10 }, (_, index) => {
      const day = `2025-12-${String(20 - index).padStart(2, "0")}`;
      const id = `lightweight-${index}`;
      const timestamp = `${day}T00:00:00.000Z`;
      return writeFile(
        join(projectSessions, `${day}T00-00-00-000Z_${id}.jsonl`),
        `${JSON.stringify({ type: "session", version: 3, id, timestamp, cwd: project })}\n`,
      );
    }),
  );
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project, sessionId: "lightweight-9" }),
  );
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
    await showSessions(page);
    await expect(page.locator('.session-item[data-session-id="lightweight-9"]')).toBeVisible({
      timeout: 20_000,
    });
    await emitRendererEvent(application, {
      type: "project-session-control-requested",
      sessionId: "control-source",
      controlRequestId: "1f1b14db-8ca1-4e63-97ac-e7c546f553d5",
      invocation: {
        _tag: "InvokeAppControl",
        command: "sessions.create-draft",
        input: {
          workspacePath: project,
          name: "Reactive draft",
          initialPrompt: "Keep this visible",
        },
      },
    });

    const draft = page.locator(".session-item[data-session-id]", { hasText: "Reactive draft" });
    await expect(draft).toBeVisible({ timeout: 1_000 });
    await draft.click();
    await expect(page.getByRole("button", { name: "Activate draft" })).toBeVisible();
    await page.getByRole("button", { name: "Current checkout" }).click();
    await page.getByRole("button", { name: "Activate draft" }).click();

    await expect(draft).toBeVisible({ timeout: 1_000 });
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
