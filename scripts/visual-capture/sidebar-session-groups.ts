import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { windowState } from "../../tests/fixtures/window-state";
import type { VisualCaptureScenario } from "./scenarios";

type Kind = "user" | "delegated";
interface FixtureSession {
  readonly id: string;
  readonly title: string;
  readonly kind: Kind;
  readonly date: string;
  readonly unread?: boolean;
  readonly resolved?: boolean;
}

const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const resolvedSessions: FixtureSession[] = [
  {
    id: id(90),
    title: "Tidy release notes",
    kind: "user",
    date: "2026-01-02",
    resolved: true,
  },
  { id: id(91), title: "Audit icon sizes", kind: "delegated", date: "2026-01-03", resolved: true },
  { id: id(92), title: "Sketch onboarding", kind: "user", date: "2026-01-04", resolved: true },
];
const userSessions: FixtureSession[] = [
  { id: id(1), title: "Design the sidebar groups", kind: "user", date: "2026-02-03" },
  { id: id(2), title: "Plan the March release", kind: "user", date: "2026-02-02" },
];
const delegatedSessions: FixtureSession[] = [
  { id: id(11), title: "Fix sidebar counts", kind: "delegated", date: "2026-02-06" },
  {
    id: id(12),
    title: "Review catalog paging",
    kind: "delegated",
    date: "2026-02-05",
    unread: true,
  },
  { id: id(13), title: "Investigate flaky test", kind: "delegated", date: "2026-02-04" },
];

function sessionDirectory(root: string, project: string) {
  return join(
    root,
    `--${resolve(project)
      .replace(/^[/\\]/, "")
      .replace(/[/\\:]/g, "-")}--`,
  );
}

/** Actual Sessions groups, with persisted purpose metadata and on-demand archive rows. */
function createScenario(
  variant: "delegated" | "user" | "mixed",
  states: readonly string[],
): VisualCaptureScenario {
  const active =
    variant === "delegated"
      ? delegatedSessions
      : variant === "user"
        ? userSessions
        : [...userSessions, ...delegatedSessions];
  const selected = active.find((session) => session.kind === "user" && !session.unread);
  const peerProjects = (project: string) =>
    variant === "mixed"
      ? [
          {
            path: `${project}-workers`,
            name: "Build tools",
            sessions: [
              { ...delegatedSessions[0]!, id: id(200), title: "Review build output" },
              { ...userSessions[0]!, id: id(202), title: "Plan build improvements", unread: true },
            ],
          },
          {
            path: `${project}-history`,
            name: "Release archive",
            sessions: [
              { ...resolvedSessions[0]!, id: id(201), title: "Publish the previous release" },
            ],
          },
          { path: `${project}-empty`, name: "Empty project", sessions: [] },
        ]
      : [];
  return {
    name: `sidebar-session-groups-${variant}`,
    description:
      variant === "mixed"
        ? "Sessions navigator with My sessions, Delegated and Resolved headers and counts"
        : `Sessions navigator with only ${variant} sessions and a Delegated header`,
    states,
    async seed(paths, theme) {
      const state = join(paths.cakeHome, "state");
      const projects = [
        {
          path: paths.project,
          name: "visual-capture-project",
          sessions: [...active, ...resolvedSessions],
        },
        ...peerProjects(paths.project),
      ];
      await Promise.all(
        [paths.userData, state, ...projects.map(({ path }) => path)].map((directory) =>
          mkdir(directory, { recursive: true }),
        ),
      );
      const all = projects.flatMap(({ path, sessions }) =>
        sessions.map((session) => ({ ...session, path })),
      );
      await Promise.all([
        writeFile(
          join(paths.userData, "window-state.json"),
          windowState({ project: paths.project, sessionId: selected?.id, theme }),
        ),
        writeFile(
          join(state, "application.json"),
          JSON.stringify({
            version: 7,
            data: {
              ...defaultApplicationState(),
              projects: projects.map(({ path, name }) => ({
                path,
                name,
                addedAt: new Date(0).toISOString(),
                lastOpenedAt: new Date(0).toISOString(),
              })),
              unreadSessionIds: all.filter((session) => session.unread).map(({ id }) => id),
            },
          }),
        ),
        writeFile(
          join(state, "session-families.json"),
          JSON.stringify({
            version: 12,
            data: {
              families: [],
              turns: [],
              spawnedSessions: [],
              sessionPurposes: all.map((session) => ({
                sessionId: session.id,
                projectPath: session.path,
                purpose: session.kind,
                createdPurpose: session.kind,
              })),
            },
          }),
        ),
        ...all.map(async (session) => {
          const timestamp = `${session.date}T00:00:00.000Z`;
          const entries = [
            { type: "session", version: 3, id: session.id, timestamp, cwd: session.path },
            { type: "session_info", id: "title", parentId: null, timestamp, name: session.title },
            {
              type: "message",
              id: "question",
              parentId: "title",
              timestamp,
              message: { role: "user", content: "What changed?", timestamp: 0 },
            },
          ];
          // Legacy resolved namespace: the archive migrates it on first observation.
          const directory = sessionDirectory(
            join(paths.cakeHome, "pi", session.resolved ? "resolved-sessions" : "sessions"),
            session.path,
          );
          await mkdir(directory, { recursive: true });
          const file = join(directory, `${session.date}T00-00-00-000Z_${session.id}.jsonl`);
          await writeFile(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
          if (session.resolved) {
            const date = new Date(timestamp);
            await utimes(file, date, date);
          }
        }),
      ]);
    },
    async prepare(page, state) {
      const list = page.getByLabel("Session conversations", { exact: true });
      const workspaceTab = (name: RegExp) =>
        page.getByRole("group", { name: "Workspace content" }).getByRole("button", { name });
      const projectChat = page.getByRole("button", {
        name: "Open Project Chat for visual-capture-project",
        exact: true,
      });
      if (variant === "mixed" && state !== "my-sessions-narrow")
        await page.getByRole("separator", { name: "Resize Workspace", exact: true }).press("End");
      if (state === "global-sessions") {
        await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
        await workspaceTab(/^All Sessions ·/).click();
        const build = list.getByRole("region", { name: "Build tools" });
        await expect(build.getByText("Plan build improvements")).toBeVisible();
        await build.getByRole("button", { name: "Delegated", exact: true }).click();
        await expect(build.getByText("Review build output")).toBeVisible();
        const history = list.getByRole("region", { name: "Release archive" });
        await history.getByRole("button", { name: "Expand Release archive" }).click();
        await history.getByRole("button", { name: "Resolved sessions" }).click();
        await expect(history.getByText("Publish the previous release")).toBeVisible();
        await expect(list.getByRole("region", { name: "Empty project" })).toBeVisible();
        await page.mouse.move(1, 1);
        return;
      }
      if (state.startsWith("my-sessions")) {
        if (state === "my-sessions-global")
          await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
        else await projectChat.click();
        if (state === "my-sessions-narrow") {
          await page.getByRole("button", { name: "Browser", exact: true }).click();
          await page
            .getByRole("separator", { name: "Resize current session sidebar" })
            .press("Home");
          const companion = page.getByRole("group", { name: "Companion content" });
          for (const name of ["Chat", "Project Sessions", "My Sessions"])
            await expect(companion.getByRole("button", { name, exact: true })).toBeVisible();
          await companion.getByRole("button", { name: "My Sessions", exact: true }).click();
          await expect(companion.locator("..")).toHaveAttribute("data-stage", "icons");
        } else {
          const compact = state === "my-sessions-compact";
          if (compact)
            await page
              .getByRole("separator", { name: "Resize Workspace", exact: true })
              .press("Home");
          const tab = workspaceTab(/^My Sessions · 3 total across all projects$/);
          await expect(tab).toHaveText(compact ? "3" : "My Sessions 3");
          await tab.click();
        }
        await expect(list.getByText("Design the sidebar groups", { exact: true })).toBeVisible();
        await expect(list.getByText("Plan build improvements", { exact: true })).toBeVisible();
        await expect(list.getByRole("region", { name: "Empty project" })).toHaveCount(0);
        await expect(list.getByRole("button", { name: "Delegated", exact: true })).toHaveCount(0);
        await expect(
          list.getByRole("button", { name: "Resolved sessions", exact: true }),
        ).toHaveCount(0);
        await page.mouse.move(1, 1);
        return;
      }
      await page
        .getByRole("button", { name: "Open Project Chat for visual-capture-project", exact: true })
        .click();
      await page.getByRole("button", { name: /^(?:Project|All) Sessions ·/ }).click();
      await expect(
        list.locator('[data-slot="conversation-navigator-row"][data-session-id]'),
      ).not.toHaveCount(0);
      const project = list.getByRole("region", { name: "visual-capture-project", exact: true });
      const resolved = project.getByRole("button", { name: "Resolved sessions", exact: true });
      const group = project.getByRole("region", { name: "Delegated", exact: true });
      await expect(group.getByRole("switch")).toBeVisible();
      await expect(group.getByRole("heading", { name: "Delegated", exact: true })).toBeVisible();
      const mine = project.getByRole("region", { name: "My Sessions", exact: true });
      await expect(mine).toBeVisible();
      await expect(mine.getByRole("switch")).toHaveCount(0);
      if (variant === "mixed") {
        await expect(list.getByRole("region", { name: "Build tools" })).toHaveCount(0);
        await expect(list.getByRole("region", { name: "Release archive" })).toHaveCount(0);
      }
      if (state === "expanded") {
        await expect(group.getByText("Review catalog paging", { exact: true })).toBeVisible();
      }
      if (state === "resolved-expanded") {
        await resolved.click();
        await expect(resolved.locator('[data-slot="group-count"]')).toHaveText("3");
        const history = project.getByRole("region", { name: "Resolved sessions" });
        const rows = history.locator('[data-slot="conversation-navigator-row"]');
        await expect(rows).toHaveCount(3);
        await expect(rows.nth(0)).toContainText("Sketch onboarding");
        await expect(rows.nth(1)).toContainText("Audit icon sizes");
        await expect(rows.nth(2)).toContainText("Tidy release notes");
        await expect(history.getByRole("heading")).toHaveCount(0);
        await expect(history.getByRole("region")).toHaveCount(0);
      }
      await page.mouse.move(1, 1);
    },
    region: (page, state) =>
      state === "my-sessions-narrow"
        ? page.getByRole("complementary", { name: "Current conversation companion" })
        : page.locator('[data-slot="workspace-navigator"]'),
  };
}

export const sidebarSessionGroupsScenarios: VisualCaptureScenario[] = [
  createScenario("delegated", ["default"]),
  createScenario("user", ["default"]),
  createScenario("mixed", [
    "default",
    "expanded",
    "resolved-expanded",
    "global-sessions",
    "my-sessions",
    "my-sessions-compact",
    "my-sessions-global",
    "my-sessions-narrow",
  ]),
];
