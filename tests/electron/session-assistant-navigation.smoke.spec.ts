import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { installLocalModelHttpGuard } from "./main-harness";
import { windowState } from "../fixtures/window-state";
import { openSession, showSessions } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const timestamp = new Date(0).toISOString();
const sourceId = "assistant-navigation-source";
const targetId = "assistant-navigation-archive";

function chunk(delta: object, finishReason: string | null = null) {
  return `data: ${JSON.stringify({ id: "navigation", object: "chat.completion.chunk", created: 0, model: "fixture-model", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
}

for (const scenario of ["migrated", "unavailable"] as const) {
  test(
    scenario === "migrated"
      ? "the session assistant opens a migrated archive and then resolves its source"
      : "a failed assistant open returns an error, restores the chat, and supports retry",
    async () => {
      test.setTimeout(60_000);
      const root = await mkdtemp(join(tmpdir(), "cake-assistant-navigation-"));
      const cakeHome = join(root, "cake-home");
      const userData = join(root, "user-data");
      const project = join(root, "project");
      const workingDirectory = join(root, "worktree");
      const activeRoot = join(cakeHome, "pi", "sessions");
      const resolvedRoot = join(cakeHome, "pi", "resolved-sessions");
      const oldActiveRoot = join(root, "old-pi", "sessions");
      const oldResolvedRoot = join(root, "old-pi", "resolved-sessions");
      const metadataRoot = join(cakeHome, "state", "resolved-project-metadata");
      const entryPath = join(metadataRoot, "projects", digest(project), `${digest(targetId)}.json`);
      const requests: Array<{ messages?: Array<{ role: string; content: unknown }> }> = [];
      const server = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => {
          body += chunk;
        });
        request.on("end", async () => {
          const summary = /Compaction: (?:compress message|merge lines)/.test(body);
          if (!summary) requests.push(JSON.parse(body));
          // The archive must be discoverable initially; remove its external
          // storage only after the assistant has been asked to navigate to it.
          if (!summary && scenario === "unavailable" && requests.length === 1) await rm(targetFile);
          const invocation = summary
            ? undefined
            : requests.length === 1
              ? { command: "sessions.open", input: { sessionId: targetId } }
              : requests.length === 2 && scenario === "migrated"
                ? {
                    command: "sessions.resolve",
                    input: { targets: [{ kind: "project", sessionId: sourceId }], resolved: true },
                  }
                : undefined;
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end(
            chunk(
              invocation
                ? {
                    tool_calls: [
                      {
                        index: 0,
                        id: `call-${requests.length}`,
                        type: "function",
                        function: { name: "cake", arguments: JSON.stringify(invocation) },
                      },
                    ],
                  }
                : {
                    content: summary
                      ? "work: companion moved between contexts"
                      : scenario === "unavailable"
                        ? "That session is no longer available"
                        : "Moved and resolved.",
                  },
            ) +
              chunk({}, invocation ? "tool_calls" : "stop") +
              "data: [DONE]\n\n",
          );
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const sourceDirectory = cakeWorkspaceSessionDirectory(project, activeRoot);
      const targetDirectory = cakeWorkspaceSessionDirectory(workingDirectory, resolvedRoot);
      const oldDirectory = cakeWorkspaceSessionDirectory(workingDirectory, oldActiveRoot);
      const sourceFile = join(sourceDirectory, `1970-01-01T00-00-00-000Z_${sourceId}.jsonl`);
      const targetFile = join(
        cakeWorkspaceSessionDirectory(workingDirectory, activeRoot),
        `1970-01-01T00-00-00-000Z_${targetId}.jsonl`,
      );
      const transcript = (id: string, cwd: string, text: string) =>
        [
          { type: "session", version: 3, id, timestamp, cwd },
          {
            type: "model_change",
            id: "model",
            parentId: null,
            timestamp,
            provider: "navigation-provider",
            modelId: "fixture-model",
          },
          {
            type: "message",
            id: "user",
            parentId: "model",
            timestamp,
            message: { role: "user", content: [{ type: "text", text }], timestamp: 0 },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n";
      await Promise.all(
        [
          userData,
          project,
          workingDirectory,
          sourceDirectory,
          targetDirectory,
          oldDirectory,
          join(metadataRoot, "projects", digest(project)),
          join(metadataRoot, "sessions", digest(targetId).slice(0, 2)),
          join(metadataRoot, "migrations"),
        ].map((path) => mkdir(path, { recursive: true })),
      );
      await writeFile(sourceFile, transcript(sourceId, project, "Find my earlier conversation."));
      const archived = transcript(targetId, workingDirectory, "Archived sharing discussion.");
      await writeFile(
        join(targetDirectory, `1970-01-01T00-00-00-000Z_${targetId}.jsonl`),
        archived,
      );
      await writeFile(join(oldDirectory, `1970-01-01T00-00-00-000Z_${targetId}.jsonl`), archived);
      await writeFile(
        entryPath,
        JSON.stringify({
          version: scenario === "migrated" ? 1 : 2,
          sessionId: targetId,
          projectPath: project,
          projectName: "project",
          workingDirectory,
          activeRoot: scenario === "migrated" ? oldActiveRoot : activeRoot,
          resolvedRoot: scenario === "migrated" ? oldResolvedRoot : resolvedRoot,
          createdAt: timestamp,
          modifiedAt: timestamp,
        }),
      );
      await writeFile(
        join(metadataRoot, "sessions", digest(targetId).slice(0, 2), `${digest(targetId)}.json`),
        JSON.stringify({ version: 1, projectPath: project }),
      );
      await writeFile(
        join(metadataRoot, "migrations", `${digest(project)}.project-archives-v1`),
        JSON.stringify({ version: 1, projectPath: project }),
      );
      await writeFile(
        join(cakeHome, "pi", "models.json"),
        JSON.stringify({
          providers: {
            "navigation-provider": {
              baseUrl: `${origin}/v1`,
              apiKey: "fixture",
              api: "openai-completions",
              models: [
                {
                  id: "fixture-model",
                  name: "Navigation fixture",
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
      await writeFile(
        join(cakeHome, "state", "application.json"),
        JSON.stringify({
          schemaVersion: 1,
          projects: [
            { path: project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
          utilityModel: {
            provider: "navigation-provider",
            modelId: "fixture-model",
            thinkingLevel: "off",
          },
        }),
      );
      await writeFile(
        join(cakeHome, "state", "worktrees.json"),
        JSON.stringify({
          schemaVersion: 1,
          records: [
            {
              projectPath: project,
              worktreePath: workingDirectory,
              branch: "agent/archive",
              baseBranch: "main",
              state: "active",
              createdAt: timestamp,
            },
          ],
        }),
      );
      await writeFile(
        join(userData, "window-state.json"),
        windowState({ project, sessionId: sourceId }),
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
        await installLocalModelHttpGuard(application, origin);
        const page = await application.firstWindow();
        // Launch starts in global Cake Chat (40566199); open the seeded source explicitly.
        await openSession(page, "Find my earlier conversation.");
        await expect(
          page
            .locator('.transcript [data-slot="message-content"]')
            .and(page.getByText("Find my earlier conversation.", { exact: true })),
        ).toBeVisible();
        // Resolved history lives in the Workspace Sessions list (582d0fc7).
        const workspace = await showSessions(page);
        await workspace.getByRole("button", { name: "Resolved sessions", exact: true }).click();
        await expect(page.locator(`.session-item[data-session-id="${targetId}"]`)).toBeVisible();
        await page.keyboard.press("ControlOrMeta+Shift+J");
        const input = page.getByRole("combobox", { name: "Ask session assistant", exact: true });
        await expect(input).toBeFocused();
        await input.fill("Take me to that session and then resolve this session.");
        await expect(input).toHaveValue("Take me to that session and then resolve this session.");
        await expect(page.getByRole("button", { name: "Send", exact: true }).last()).toBeEnabled();
        await input.press("Enter");
        if (scenario === "unavailable") {
          await expect.poll(() => requests.length).toBe(2);
          expect(
            requests[1]!
              .messages!.filter((message) => message.role === "tool")
              .map((message) => JSON.parse(String(message.content))),
          ).toContainEqual(expect.objectContaining({ command: "sessions.open", ok: false }));
          await expect(
            page
              .locator('.transcript [data-slot="message-content"]')
              .and(page.getByText("Find my earlier conversation.", { exact: true })),
          ).toBeVisible();
          await expect(
            page.getByText("That session is no longer available", { exact: true }),
          ).toBeVisible();
          const live = page.locator('[data-slot="content-transition-live"]').first();
          await expect(live).not.toHaveClass(/opacity-0/);
          expect(await live.evaluate((element) => element.inert)).toBe(false);
          // The quick assistant keeps its reply open over the composer until dismissed.
          const quick = page.getByRole("dialog", { name: "Quick session assistant", exact: true });
          await page.keyboard.press("Escape");
          await expect(quick).toHaveCount(0);
          const composer = page.getByRole("combobox", { name: "Message", exact: true });
          await composer.click();
          await expect(composer).toBeFocused();
          await composer.pressSequentially("Continue the original conversation.");
          await expect(composer).toHaveValue("Continue the original conversation.");
          await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
          // Repair the external storage boundary and retry the same stopped observation.
          await writeFile(targetFile, archived);
          const entry = JSON.parse(await readFile(entryPath, "utf8"));
          await writeFile(entryPath, JSON.stringify({ ...entry, activeRoot, resolvedRoot }));
          await page.locator(`.session-item[data-session-id="${targetId}"] .session-row`).click();
          await expect(page.locator('[data-slot="session-pane"]')).toHaveAttribute(
            "data-session-id",
            targetId,
          );
          await expect(
            page
              .locator('.transcript [data-slot="message-content"]')
              .and(page.getByText("Archived sharing discussion.", { exact: true })),
          ).toBeVisible();
          expect(await readFile(sourceFile, "utf8")).toContain("Find my earlier conversation.");
          return;
        }
        await expect(page.locator('[data-slot="session-pane"]')).toHaveAttribute(
          "data-session-id",
          targetId,
          { timeout: 15_000 },
        );
        await expect(
          page
            .locator('.transcript [data-slot="message-content"]')
            .and(page.getByText("Archived sharing discussion.", { exact: true })),
        ).toBeVisible();
        await expect.poll(() => requests.length).toBe(3);
        const results = requests[2]!
          .messages!.filter((message) => message.role === "tool")
          .map((message) => String(message.content));
        expect(
          results.some(
            (result) =>
              result.includes('"command": "sessions.open"') && result.includes('"ok": true'),
          ),
        ).toBe(true);
        expect(results.map((result) => JSON.parse(result))).toContainEqual(
          expect.objectContaining({ command: "sessions.resolve", ok: true }),
        );
        const entry = JSON.parse(await readFile(entryPath, "utf8"));
        expect(entry).toMatchObject({ version: 2, activeRoot, resolvedRoot });
        expect(await readFile(targetFile, "utf8")).toBe(archived);
        // Resolution is metadata now: Pi's original stays in its normal namespace.
        expect(await readFile(sourceFile, "utf8")).toContain("Find my earlier conversation.");
        const resolution = JSON.parse(
          await readFile(join(metadataRoot, "resolution.json"), "utf8"),
        );
        expect(resolution.directories[sourceDirectory]).toContain(sourceId);
      } finally {
        await application.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await rm(root, { recursive: true, force: true });
      }
    },
  );
}
