import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { saveClipboardSnapshot, restoreClipboardSnapshot } from "./clipboard-harness";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { seedSessionChanges } from "../fixtures/session-changes";
import { openSession } from "./fixtures/workspace-navigation";
import {
  startFixtureModelServer,
  fixtureTextReply,
  writeFixtureModels,
  fixtureDefaultPreset,
} from "./fixtures/fixture-model";
for (const theme of ["light", "dark"] as const)
  test(`semantic review shares a tool-free Pi conversation through completion (${theme})`, async ({}, info) => {
    test.setTimeout(120000);
    const dir = await mkdtemp(join(tmpdir(), "semantic-review-"));
    const paths = {
      project: join(dir, "project"),
      cakeHome: join(dir, "home"),
      userData: join(dir, "user"),
    };
    const server = await startFixtureModelServer({
      assistant: (body, index) =>
        index === 2 && body.includes("Shorten the proposed prompt")
          ? undefined
          : fixtureTextReply(
              body.includes("Draft the output")
                ? "<review-output>Check the removed declaration.</review-output>"
                : "Inspect the changes in [review-pane.ts](#review/src/review-pane.ts).",
            ),
    });
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    try {
      const { worktree } = await seedSessionChanges(paths, theme);
      const module = "src/chrome/layout.ts";
      await mkdir(join(worktree, "src/chrome"));
      await writeFile(
        join(worktree, module),
        "import {paneWidth} from '../review-pane';\nexport const layoutWidth=paneWidth;\n",
      );
      const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: worktree });
      await git("add", module);
      await git(
        "commit",
        "--only",
        "-m",
        "Connect the changes pane to the workspace layout",
        "--",
        module,
      );
      const timestamp = new Date(0).toISOString(),
        parentSessionId = "session-changes-review",
        sessionId = "review-child";
      const sessionPath = cakeWorkspaceSessionDirectory(
        worktree,
        join(paths.cakeHome, "pi/sessions"),
      );
      await writeFile(
        join(sessionPath, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
        [
          { type: "session", version: 3, id: sessionId, cwd: worktree, timestamp },
          {
            type: "message",
            id: "child-input",
            parentId: null,
            timestamp,
            message: {
              role: "user",
              content: "Keep the index separate from unstaged edits.",
              timestamp: 0,
            },
          },
        ]
          .map((s) => JSON.stringify(s))
          .join("\n") + "\n",
      );
      // Family startup legitimately removes never-materialized reservations. A retired child has a Pi archive even though its checkout no longer exists.
      if (theme === "light") {
        const retired = join(dir, "retired-checkout");
        const archive = cakeWorkspaceSessionDirectory(
          retired,
          join(paths.cakeHome, "pi/resolved-sessions"),
        );
        await mkdir(archive, { recursive: true });
        await writeFile(
          join(archive, "1970-01-01T00-00-00-000Z_archived-child.jsonl"),
          [
            { type: "session", version: 3, id: "archived-child", cwd: retired, timestamp },
            {
              type: "message",
              id: "request",
              parentId: null,
              timestamp,
              message: { role: "user", content: "Review the archived contribution.", timestamp: 0 },
            },
          ]
            .map((e) => JSON.stringify(e))
            .join("\n") + "\n",
        );
      }
      await writeFile(
        join(paths.cakeHome, "state/session-families.json"),
        JSON.stringify({
          version: 12,
          data: {
            families: [
              {
                familyId: "family-review",
                parentSessionId,
                projectPath: paths.project,
                workingDirectory: worktree,
                createdAt: timestamp,
                children: [
                  ...(theme === "light"
                    ? [
                        {
                          sessionId: "archived-child",
                          parentSessionId,
                          requestId: "archived-request",
                          workingDirectory: join(dir, "retired-checkout"),
                          createdAt: timestamp,
                        },
                      ]
                    : []),
                  {
                    sessionId,
                    parentSessionId,
                    requestId: "child-request",
                    workingDirectory: worktree,
                    createdAt: timestamp,
                  },
                ],
              },
            ],
            turns: [],
            spawnedSessions: [],
          },
        }),
      );
      await writeFixtureModels(paths.cakeHome, {
        baseUrl: server.baseUrl,
        provider: "anthropic",
        modelId: "fixture",
      });
      const state = join(paths.cakeHome, "state/application.json");
      const value = JSON.parse(await readFile(state, "utf8"));
      Object.assign(
        value.data,
        fixtureDefaultPreset({ provider: "anthropic", modelId: "fixture" }),
      );
      await writeFile(state, JSON.stringify(value));
      const cwd = resolve(import.meta.dirname, "../..");
      app = await electron.launch({
        args: [cwd],
        cwd,
        env: {
          ...process.env,
          CAKE_ELECTRON_SMOKE: "1",
          CAKE_HOME: paths.cakeHome,
          CAKE_ELECTRON_USER_DATA: paths.userData,
          PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
      });
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1440, height: 860 });
      await openSession(page, "Review changes");
      await page.getByRole("button", { name: "Review changes · 4 commits", exact: true }).click();
      const tree = theme === "dark";
      if (!tree) {
        await page.getByRole("button", { name: "Review session tree", exact: true }).click();
        await expect(
          page.getByText(/No recorded contribution range for child archived-child/),
        ).toBeVisible();
        await expect(page.getByRole("dialog", { name: "Semantic review" })).toHaveCount(0);
        expect(server.assistantRequests).toHaveLength(0);
      }
      await page
        .getByRole("button", { name: tree ? "Review session tree" : "Review branch", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "Semantic review" });
      await expect(dialog.getByText("Where it slots in")).toBeVisible();
      await expect.poll(() => server.assistantRequests.length).toBe(1);
      expect(JSON.parse(server.assistantRequests[0]!).tools ?? []).toEqual([]);
      if (tree)
        expect(server.assistantRequests[0]).toContain(
          "Keep the index separate from unstaged edits.",
        );
      else
        expect(server.assistantRequests[0]).not.toContain(
          "Keep the index separate from unstaged edits.",
        );
      await expect(dialog.getByText(/Inspect the changes in/)).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${theme}-overview.png`) });
      await dialog.getByRole("link", { name: "review-pane.ts" }).click();
      await expect(dialog.getByRole("heading", { name: "review-pane.ts" })).toBeVisible();
      await dialog.getByRole("button", { name: "Overview & Diagram" }).click();
      await dialog
        .getByRole("navigation")
        .getByRole("button", { name: /review-pane.ts/ })
        .click();
      await dialog.locator("summary").getByText("paneWidth", { exact: true }).click();
      await expect(
        dialog
          .getByRole("table", { name: "Code changes" })
          .getByRole("row")
          .filter({ hasText: /\+\s*export const paneWidth = 334/ }),
      ).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${theme}-file.png`) });
      await dialog.getByRole("button", { name: "Diff", exact: true }).click();
      await expect(dialog.getByText(/diff --git/)).toBeVisible();
      await dialog.getByRole("button", { name: "Ask in chat" }).click();
      await expect(dialog.getByRole("button", { name: /About src\/review-pane/ })).toBeVisible();
      await dialog.getByRole("button", { name: "Complete review →", exact: true }).first().click();
      await dialog.getByRole("button", { name: "Draft from Review Chat" }).click();
      const output = dialog.getByLabel("Review output prompt");
      await expect(output).toHaveValue("Check the removed declaration.");
      expect(server.assistantRequests[1]).toContain("Inspect the changes in");
      expect(JSON.parse(server.assistantRequests[1]!).tools ?? []).toEqual([]);
      await output.fill("Check the removal and run contract tests.");
      await dialog.getByRole("button", { name: "← Back to review" }).click();
      await expect(dialog.getByText(/diff --git/)).toBeVisible();
      await dialog.getByRole("button", { name: "Complete review →", exact: true }).first().click();
      await expect(output).toHaveValue("Check the removal and run contract tests.");
      await saveClipboardSnapshot(app, "semantic-review");
      try {
        await dialog.getByRole("button", { name: "Copy prompt" }).click();
        await expect(dialog.getByText("Copied", { exact: true })).toBeVisible();
        expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(
          "Check the removal and run contract tests.",
        );
      } finally {
        await restoreClipboardSnapshot(app, "semantic-review");
      }
      expect(server.assistantRequests).toHaveLength(2);
      await page.screenshot({ path: info.outputPath(`${theme}-complete.png`) });
      if (tree) {
        const composer = dialog.getByRole("combobox", { name: "Ask Review Chat" });
        await composer.fill("Shorten the proposed prompt");
        await composer.press("Enter");
        await expect.poll(() => server.assistantRequests.length).toBe(3);
        expect(server.assistantRequests[2]).toContain(
          "Current editable review output:\\nCheck the removal and run contract tests.",
        );
        await output.fill("Keep this newer edit.");
        server.write("<review-output>Verify the contract.</review-output>");
        server.release();
        const apply = dialog.getByRole("button", { name: "Use suggested revision" });
        await expect(apply).toBeVisible();
        await expect(output).toHaveValue("Keep this newer edit.");
        await page.screenshot({ path: info.outputPath(`${theme}-revision.png`) });
        await apply.click();
        await expect(output).toHaveValue("Verify the contract.");
        const edited = "!printf literal-review-feedback";
        await output.fill(edited);
        expect(server.assistantRequests).toHaveLength(3);
        await dialog.getByRole("button", { name: "Send to Parent session" }).click();
        await expect.poll(() => server.assistantRequests.length).toBe(4);
        expect(server.assistantRequests[3]).toContain(edited);
        expect(server.assistantRequests[3]).toContain("Show me what’s ready to merge.");
        expect(server.assistantRequests[3]).not.toContain("You are Review Chat.");
      } else {
        await expect(dialog.getByRole("button", { name: "Send to Parent session" })).toHaveCount(0);
        // An ordinary Project Session intercepts this prefix as a shell command.
        // Review Chat must instead deliver it as inert text on the same tool-free session.
        const composer = dialog.getByRole("combobox", { name: "Ask Review Chat" });
        await composer.fill("!printf review-shell-check");
        await composer.press("Enter");
        await expect.poll(() => server.assistantRequests.length).toBe(3);
        expect(server.assistantRequests[2]).toContain("!printf review-shell-check");
        expect(JSON.parse(server.assistantRequests[2]!).tools ?? []).toEqual([]);
      }
    } finally {
      await app?.close();
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
