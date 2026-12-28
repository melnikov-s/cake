import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { agent } from "./integration-icons.ts";
import { recoveryRecordFileName } from "../../src/services/storage/internal/recoveryRecordFiles";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../src/contracts/application/application-data";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import { windowState } from "../../tests/fixtures/window-state";
import { browserRail } from "../../tests/integration/fixtures/browser-navigation";
import type { VisualCaptureScenario } from "./scenarios";

type Kind = "user" | "delegated";
interface FixtureSession {
  readonly id: string;
  readonly title: string;
  readonly kind: Kind;
  readonly date: string;
  readonly unread?: boolean;
  readonly resolved?: boolean;
  readonly parentId?: string;
  readonly handoffFrom?: string;
  readonly integration?: string;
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

const linkedSessions: FixtureSession[] = [
  { id: id(51), title: "Sidebar spacing", kind: "user", date: "2026-02-01" },
  { id: id(52), title: "Mobile layout", kind: "user", date: "2026-02-02" },
  {
    id: id(53),
    title: "Mobile layout",
    kind: "user",
    date: "2026-02-03",
    integration: "aquifer",
    handoffFrom: id(52),
  },
  {
    id: id(54),
    title: "Fix iPhone sign-in",
    kind: "delegated",
    date: "2026-02-04",
    integration: "aquifer",
  },
  {
    id: id(55),
    title: "Fix iPhone sign-in",
    kind: "delegated",
    date: "2026-02-05",
    handoffFrom: id(54),
  },
  {
    id: id(56),
    title: "Fix iPhone sign-in",
    kind: "delegated",
    date: "2026-02-06",
    integration: "notes",
    handoffFrom: id(55),
  },
  { id: id(57), title: "Update empty states", kind: "delegated", date: "2026-02-01" },
];

const longTitles = [
  "Sign in with a passkey",
  "Show plan usage in the sidebar",
  "Send a message when a check fails",
  "Update libraries with known vulnerabilities",
  "Show who is signed in to the browser app",
  "Protect the editor server from websites",
  "Remove duplicate Electron tests",
  "Keep drafts when a project moves",
];
const longSessions = (kind: Kind, start: number, count: number, resolved = false) =>
  Array.from({ length: count }, (_, index): FixtureSession => ({
    id: id(start + index),
    title: `${longTitles[index % longTitles.length]!} ${index + 1}`,
    kind,
    date: new Date(Date.UTC(2026, 1, 28) - index * 86_400_000).toISOString().slice(0, 10),
    resolved,
  }));

function sessionDirectory(root: string, project: string) {
  return join(
    root,
    `--${resolve(project)
      .replace(/^[/\\]/, "")
      .replace(/[/\\:]/g, "-")}--`,
  );
}

/**
 * A project with a merge queue whose check never ends. Unless it stays empty, the first two
 * delegated sessions wait there, 12 minutes before their batch.
 */
async function seedMergeQueue(state: string, project: string, empty: boolean) {
  const change = async (file: string, edit: (data: Record<string, unknown>) => object) => {
    const document = JSON.parse(await readFile(join(state, file), "utf8"));
    await writeFile(join(state, file), JSON.stringify({ ...document, data: edit(document.data) }));
  };
  const coordinatorSessionId = projectChatSessionId(project);
  const createdAt = new Date(0).toISOString();
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Cake", "-c", "user.email=cake@example.test", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git(project, "init", "-q", "-b", "main");
  git(project, "commit", "-q", "--allow-empty", "-m", "Base");
  const queued = delegatedSessions.slice(0, empty ? 0 : 2).map((session, index) => {
    const worktreePath = join(project, `../merge-queue-${index}`);
    git(project, "worktree", "add", "-q", "-b", `agent/merge-queue-${index}`, worktreePath);
    git(worktreePath, "commit", "-q", "--allow-empty", "-m", session.title);
    return { ...session, worktreePath, commit: git(worktreePath, "rev-parse", "HEAD") };
  });
  await writeFile(
    join(state, "worktrees.json"),
    JSON.stringify({
      schemaVersion: 1,
      records: queued.map(({ worktreePath }, index) => ({
        projectPath: project,
        worktreePath,
        branch: `agent/merge-queue-${index}`,
        baseBranch: "main",
        createdAt,
      })),
    }),
  );
  await change("application.json", (data) => ({
    ...data,
    projects: (data.projects as Array<{ path: string }>).map((item) =>
      item.path === project
        ? {
            ...item,
            autoMergeEnabled: true,
            settings: { ...defaultProjectSettings(), mergeCheckCommand: "sleep 60" },
          }
        : item,
    ),
  }));
  await change("session-families.json", (data) => ({
    ...data,
    spawnedSessions: queued.map((session) => ({
      sessionId: session.id,
      projectPath: project,
      workingDirectory: session.worktreePath,
      title: session.title,
      requester: { sessionId: coordinatorSessionId, title: "Project Chat", kind: "cake-chat" },
      reportDelivered: true,
      handoffSettled: true,
    })),
    autoMergeRequests: queued.map((session) => ({
      id: `queued-${session.id}`,
      sessionId: session.id,
      projectPath: project,
      workspacePath: session.worktreePath,
      coordinatorSessionId,
      commit: session.commit,
      epoch: "visual",
      runId: "visual",
      settledAt: createdAt,
      state: "ready",
      readyToMerge: true,
      queuedAt: Date.now() - 17.5 * 60_000,
    })),
  }));
}

async function prepareMergeQueue(page: Page, group: Locator, state: string) {
  await group.getByRole("button", { name: /^Merge queue: (?:2 waiting|empty)/ }).click();
  const dialog = page.getByRole("dialog", { name: "Merge queue", exact: true });
  await expect(dialog.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  if (state === "paused") {
    await dialog.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(dialog.getByText("Paused · 2 waiting", { exact: true })).toBeVisible();
  }
  if (state === "checking") {
    await dialog.getByRole("button", { name: "Start now", exact: true }).click();
    await expect(dialog.getByText("Checking 2", { exact: true })).toBeVisible();
  }
}

/** Actual Sessions groups, with persisted purpose metadata and on-demand archive rows. */
function createScenario(
  variant:
    | "delegated"
    | "queue"
    | "queue-empty"
    | "user"
    | "mixed"
    | "families"
    | "long"
    | "handoffs",
  states: readonly string[],
): VisualCaptureScenario {
  const long = variant === "long";
  const queue = variant === "queue" || variant === "queue-empty";
  const archived = long ? longSessions("user", 900, 12, true) : resolvedSessions;
  const linked = variant === "handoffs";
  const active = linked
    ? linkedSessions
    : long
      ? [...userSessions, ...longSessions("delegated", 1000, 45)]
      : variant === "delegated" || queue
        ? delegatedSessions
        : variant === "user"
          ? userSessions
          : [...userSessions, ...delegatedSessions];
  const selected = active.find((session) => session.kind === "user" && !session.unread);
  const families = variant === "families";
  const mixed = variant === "mixed" || families;
  const peerProjects = (project: string) =>
    long
      ? ["Build tools", "Documentation", "Mobile app", "Website", "Release scripts"].map(
          (name, index) => ({
            path: `${project}-peer-${index}`,
            name,
            sessions: [
              ...longSessions("user", 2000 + index * 100, 45),
              ...longSessions("delegated", 2050 + index * 100, 45),
            ],
          }),
        )
      : mixed
        ? [
            {
              path: `${project}-workers`,
              name: "Build tools",
              sessions: [
                { ...delegatedSessions[0]!, id: id(200), title: "Review build output" },
                {
                  ...userSessions[0]!,
                  id: id(202),
                  title: "Plan build improvements",
                  unread: true,
                },
                ...(families
                  ? [
                      {
                        ...delegatedSessions[0]!,
                        id: id(210),
                        title: "Review cache strategies",
                        parentId: id(202),
                      },
                      {
                        ...delegatedSessions[0]!,
                        id: id(211),
                        title: "Measure warm builds",
                        parentId: id(210),
                      },
                      ...[
                        "Check artifact sizes",
                        "Review bundler config",
                        "Update the toolchain",
                        "Test fresh installs",
                        "Document the release flow",
                        "Profile build startup",
                        "Simplify CI jobs",
                        "Tidy fixture setup",
                        "Review compiler warnings",
                      ].map((title, index) => ({
                        ...userSessions[0]!,
                        id: id(220 + index),
                        title,
                        date: `2026-01-${20 - index}`,
                      })),
                    ]
                  : []),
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
    description: linked
      ? "Handoff peers, previous transcript and navigation to the current session"
      : long
        ? "Groups with more than 40 sessions: Show more ends each group, above Resolved sessions"
        : families
          ? "Cross-project My Sessions with nested families, no paging, and the shared Resolve action"
          : mixed
            ? "Sessions navigator with My sessions, Delegated and Resolved headers and counts"
            : queue
              ? "Merge queue button under the Delegated header, with its dialog open"
              : `Sessions navigator with only ${variant} sessions, without the empty section`,
    states,
    async seed(paths, theme) {
      const state = join(paths.cakeHome, "state");
      if (linked) {
        for (const directory of ["integrations", "integration-approvals", "session-bindings"])
          await mkdir(join(state, directory), { recursive: true });
        for (const { id, source } of [
          agent("aquifer", "Aquifer", 'icon: "lake",'),
          agent("notes", "Notes", 'icon: "river",'),
        ]) {
          await writeFile(join(state, "integrations", id + ".ts"), source);
          await writeFile(
            join(state, "integration-approvals", id + ".json"),
            JSON.stringify({
              version: 1,
              path: "/Users/you/agents/" + id + ".ts",
              fingerprint: createHash("sha256").update(source).digest("hex"),
            }),
          );
        }
      }
      const projects = [
        {
          path: paths.project,
          name: "visual-capture-project",
          sessions: [...active, ...archived],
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
              families: families
                ? [
                    {
                      familyId: "visual-build-family",
                      parentSessionId: id(202),
                      projectPath: projects[1]!.path,
                      workingDirectory: projects[1]!.path,
                      createdAt: new Date(0).toISOString(),
                      children: all
                        .filter((session) => session.parentId)
                        .map((session) => ({
                          sessionId: session.id,
                          parentSessionId: session.parentId,
                          requestId: `visual-build-${session.id}`,
                          workingDirectory: session.path,
                          createdAt: new Date(0).toISOString(),
                        })),
                    },
                  ]
                : [],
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
          if (session.integration || session.handoffFrom) {
            await writeFile(
              join(state, "session-bindings", recoveryRecordFileName(session.id)),
              JSON.stringify({
                version: 1,
                data: {
                  sessionId: session.id,
                  integration: session.integration ?? "pi",
                  nativeRef: session.id,
                  workingDirectory: session.path,
                  sessionDirectory: resolve(paths.cakeHome, "pi", "sessions"),
                  createdAt: Date.parse(timestamp),
                  modifiedAt: Date.parse(timestamp),
                  name: session.title,
                  messageCount: 2,
                  handoffFrom: session.handoffFrom,
                },
              }),
            );
            if (session.integration) return;
          }
          await mkdir(directory, { recursive: true });
          const file = join(directory, `${session.date}T00-00-00-000Z_${session.id}.jsonl`);
          await writeFile(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
          if (session.resolved || families || long || linked) {
            const date = new Date(timestamp);
            await utimes(file, date, date);
          }
        }),
      ]);
      if (queue) await seedMergeQueue(state, paths.project, variant === "queue-empty");
    },
    async prepare(page, state) {
      if (long) return prepareLongSessionGroups(page, state);
      const list = page.getByLabel("Session conversations", { exact: true });
      const workspaceTab = (name: RegExp) =>
        page.getByRole("group", { name: "Workspace content" }).getByRole("button", { name });
      const projectChat = page.getByRole("button", {
        name: "Open Project Chat for visual-capture-project",
        exact: true,
      });
      if (linked) {
        await projectChat.click();
        await workspaceTab(/^Project Sessions,/).click();
        const row = (i: number) =>
          list.locator(`[data-slot="conversation-navigator-row"][data-session-id="${id(i)}"]`);
        await expect(list.locator('[data-slot="handoff-rail"]')).toHaveCount(5);
        await row(54).getByText("Fix iPhone sign-in").click();
        const jump = page.getByRole("button", { name: "Open current session →" });
        await expect(jump).toBeVisible();
        await expect(page.getByText(/Next is the rollout/)).toBeVisible();
        if (state === "current") {
          await jump.click();
          await expect(row(56)).toHaveAttribute("data-navigation-active", "true");
          await expect(jump).toHaveCount(0);
          await expect(page.locator(".workbench-composer").first()).toBeVisible();
          await expect(page.getByText(/Next is the rollout/)).toBeVisible();
          await expect(page.getByText("Could not open session")).toHaveCount(0);
        }
        await page.mouse.move(1, 1);
        return;
      }
      if (mixed && state !== "my-sessions-narrow")
        await page.getByRole("separator", { name: "Resize Workspace", exact: true }).press("End");
      if (state === "global-sessions") {
        await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
        await workspaceTab(/^All Sessions,/).click();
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
          const total = families ? 12 : 3;
          const tab = workspaceTab(new RegExp(`^My Sessions, ${total} total across all projects$`));
          await expect(tab).toHaveText(compact ? String(total) : `My Sessions ${total}`);
          await tab.click();
        }
        await expect(list.getByText("Design the sidebar groups", { exact: true })).toBeVisible();
        await expect(list.getByText("Plan build improvements", { exact: true })).toBeVisible();
        await expect(list.getByRole("region", { name: "Empty project" })).toHaveCount(0);
        await expect(list.getByRole("button", { name: "Delegated", exact: true })).toHaveCount(0);
        await expect(
          list.getByRole("button", { name: "Resolved sessions", exact: true }),
        ).toHaveCount(0);
        if (families) {
          const rows = list.locator('[data-slot="conversation-navigator-row"]');
          const root = rows.filter({ hasText: "Plan build improvements" });
          const child = rows.filter({ hasText: "Review cache strategies" });
          const grandchild = rows.filter({ hasText: "Measure warm builds" });
          const expandRoot = root.getByRole("button", { name: "Expand Plan build improvements" });
          await expect(rows).toHaveCount(12);
          await expect(rows.last()).toBeInViewport();
          await expect(list.getByRole("button", { name: "Show more" })).toHaveCount(0);
          await expect(expandRoot).toHaveAttribute("aria-expanded", "false");
          await expect(child).toHaveCount(0);
          await expect(grandchild).toHaveCount(0);
          if (state === "my-sessions-collapsed") {
            await page.mouse.move(1, 1);
            return;
          }
          if (state === "my-sessions-search") {
            await page
              .getByRole("searchbox", { name: "Search sessions" })
              .fill("Measure warm builds");
            await expect(rows).toHaveCount(3);
            await expect(grandchild).toBeVisible();
            await page.mouse.move(1, 1);
            return;
          }
          await expandRoot.click();
          await expect(grandchild).toHaveCount(0);
          await child.getByRole("button", { name: "Expand Review cache strategies" }).click();
          await expect(rows).toHaveCount(14);
          await expect(root).toHaveAttribute("data-depth", "0");
          await expect(child).toHaveAttribute("data-depth", "1");
          await expect(grandchild).toHaveAttribute("data-depth", "2");
          await expect(child.locator(".session-resolve-action")).toHaveCount(0);
          await root.getByText("Plan build improvements", { exact: true }).hover();
          const resolve = root.getByRole("button", {
            name: "Resolve Plan build improvements",
            exact: true,
          });
          await expect(resolve).toHaveCSS("opacity", "1");
          if (state === "my-sessions-resolved") {
            await resolve.click();
            await expect(workspaceTab(/^My Sessions, 11 total across all projects$/)).toBeVisible();
            await expect(rows).toHaveCount(11);
            await expect(root).toHaveCount(0);
            await expect(child).toHaveCount(0);
            await expect(grandchild).toHaveCount(0);
            await expect(rows.last()).toBeInViewport();
            await page.mouse.move(1, 1);
          }
        } else await page.mouse.move(1, 1);
        return;
      }
      if (state === "last-resolved") {
        const mineTab = workspaceTab(/^My Sessions,/);
        await projectChat.click();
        await mineTab.click();
        for (const { title } of userSessions) {
          const row = list
            .locator('[data-slot="conversation-navigator-row"]')
            .filter({ hasText: title });
          await row.getByText(title, { exact: true }).hover();
          await row.getByRole("button", { name: `Resolve ${title}`, exact: true }).click();
          await expect(row).toHaveCount(0);
        }
        await expect(mineTab).toHaveCount(0);
        await expect(workspaceTab(/^Project Sessions,/)).toHaveAttribute("aria-pressed", "true");
        await expect(workspaceTab(/^Project Sessions,/)).toBeFocused();
      }
      const empty = state === "empty";
      const none = empty || state === "last-resolved";
      const projectName = empty ? "Empty project" : "visual-capture-project";
      await page
        .getByRole("button", { name: `Open Project Chat for ${projectName}`, exact: true })
        .click();
      await workspaceTab(/^Project Sessions,/).click();
      const project = list.getByRole("region", { name: projectName, exact: true });
      const resolved = project.getByRole("button", { name: "Resolved sessions", exact: true });
      const group = project.getByRole("region", { name: "Delegated", exact: true });
      const mine = project.getByRole("region", { name: "My Sessions", exact: true });
      const mineHeading = mine.getByRole("heading", { name: "My Sessions", exact: true });
      const delegatedHeading = group.getByRole("heading", { name: "Delegated", exact: true });
      const count = '[data-slot="group-count"]';
      const kindCount = (kind: Kind) =>
        none ? 0 : active.filter((session) => session.kind === kind).length;
      const sections = [
        { heading: mineHeading, label: "My Sessions", total: kindCount("user") },
        { heading: delegatedHeading, label: "Delegated", total: kindCount("delegated") },
      ];
      await expect(resolved.locator(count)).toHaveText(
        empty ? "0" : String(resolvedSessions.length + (none ? userSessions.length : 0)),
      );
      for (const { heading, total } of sections) {
        if (total) await expect(heading.locator(count)).toHaveText(String(total));
        else await expect(heading).toHaveCount(0);
      }
      await expect(workspaceTab(/^My Sessions,/)).toHaveCount(
        variant === "delegated" || queue || state === "last-resolved" ? 0 : 1,
      );
      await expect(resolved).toHaveAttribute("aria-expanded", "false");
      await expect(project.getByRole("region", { name: "Resolved sessions" })).toHaveCount(0);
      await expect(mineHeading.getByRole("button")).toHaveCount(0);
      await expect(delegatedHeading.getByRole("button")).toHaveCount(0);
      const labels = [
        ...sections.flatMap(({ heading, label, total }) =>
          total ? [heading.getByText(label, { exact: true })] : [],
        ),
        resolved.getByText("Resolved sessions", { exact: true }),
      ];
      await expect
        .poll(async () => {
          const bounds = await Promise.all(labels.map((label) => label.boundingBox()));
          if (bounds.some((box) => box === null)) return Infinity;
          const leftEdges = bounds.map((box) => box?.x ?? Infinity);
          return Math.max(...leftEdges) - Math.min(...leftEdges);
        })
        .toBeLessThanOrEqual(0.5);
      // Auto-merge stays available when nothing is delegated.
      await expect(project.getByRole("switch", { name: /^Auto-merge:/ })).toBeVisible();
      await expect(mine.getByRole("switch")).toHaveCount(0);
      if (variant === "mixed") {
        await expect(list.getByRole("region", { name: "Build tools" })).toHaveCount(0);
        await expect(list.getByRole("region", { name: "Release archive" })).toHaveCount(0);
      }
      if (queue) await prepareMergeQueue(page, group, state);
      if (state === "expanded") {
        await expect(group.getByText("Review catalog paging", { exact: true })).toBeVisible();
      }
      if (state === "resolved-expanded") {
        await resolved.click();
        await expect(resolved.locator(count)).toHaveText("3");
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
      linked && state !== "sidebar"
        ? page.locator("body")
        : state === "my-sessions-narrow"
          ? page.getByRole("complementary", { name: "Current conversation companion" })
          : page.locator('[data-slot="workspace-navigator"]'),
  };
}

/** The merge queue's popup in the browser app, which alone has the phone layout. */
export async function prepareBrowserMergeQueue(page: Page, state: string) {
  await openProjectSessions(page, "Open Project Chat for visual-capture-project");
  const group = page.getByRole("region", { name: "Delegated", exact: true });
  await prepareMergeQueue(page, group, state);
  await page.mouse.move(1, 1);
}

async function openProjectSessions(page: Page, chat: string) {
  await (await browserRail(page)).getByRole("button", { name: chat, exact: true }).click();
  const toggle = page.locator('[data-slot="shell-workspace-toggle"]');
  if ((await toggle.count()) && (await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  await page
    .getByRole("group", { name: "Workspace content" })
    .getByRole("button", { name: /^(?:Project|All) Sessions,/ })
    .click();
}

/** Scrolls to the end of the first long Delegated group, on desktop or a phone. */
export async function prepareLongSessionGroups(page: Page, state: string) {
  await openProjectSessions(
    page,
    state === "all-projects" ? "Open Cake Chat" : "Open Project Chat for visual-capture-project",
  );
  const resize = page.getByRole("separator", { name: "Resize Workspace", exact: true });
  if (await resize.isVisible()) await resize.press("End");
  const list = page.getByLabel("Session conversations", { exact: true });
  const project = list.getByRole("region", {
    name: state === "all-projects" ? "Build tools" : "visual-capture-project",
    exact: true,
  });
  const group = project.getByRole("region", { name: "Delegated", exact: true });
  if (state === "all-projects")
    await project.getByRole("button", { name: "Delegated", exact: true }).click();
  const rows = group.locator('[data-slot="conversation-navigator-row"]');
  const showMore = group.getByRole("button", { name: "Show more", exact: true });
  await expect(rows).toHaveCount(40);
  if (state === "revealed") {
    await showMore.click();
    await expect(rows).toHaveCount(45);
    await expect(showMore).toHaveCount(0);
  }
  const resolved = project.getByRole("button", { name: "Resolved sessions", exact: true });
  if (state === "resolved-expanded") {
    await resolved.click();
    await expect(project.getByRole("button", { name: "Show more", exact: true })).toHaveCount(2);
  }
  await resolved.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(resolved).toBeInViewport();
  await page.mouse.move(1, 1);
}

const longStates = ["default", "revealed", "resolved-expanded", "all-projects"] as const;
const longScenario = createScenario("long", longStates);

export const browserSidebarSessionGroupsScenario = {
  name: "browser-sidebar-session-groups-long",
  description: `${longScenario.description}, in the browser app and on phones`,
  states: longStates,
};
export const seedLongSessionGroups = longScenario.seed;

const queueStates = ["default", "paused", "checking"] as const;
const queueScenario = createScenario("queue", queueStates);
export const browserMergeQueueScenario = {
  name: "browser-merge-queue",
  description: `${queueScenario.description}, in the browser app and on phones`,
  states: queueStates,
};
export const seedMergeQueueSessions = queueScenario.seed;

export const sidebarSessionGroupsScenarios: VisualCaptureScenario[] = [
  longScenario,
  createScenario("handoffs", ["sidebar", "previous", "current"]),
  createScenario("delegated", ["default"]),
  queueScenario,
  createScenario("queue-empty", ["default"]),
  createScenario("user", ["default", "last-resolved"]),
  createScenario("families", [
    "my-sessions-collapsed",
    "my-sessions-search",
    "my-sessions-hover",
    "my-sessions-resolved",
  ]),
  createScenario("mixed", [
    "default",
    "empty",
    "expanded",
    "resolved-expanded",
    "global-sessions",
    "my-sessions",
    "my-sessions-compact",
    "my-sessions-global",
    "my-sessions-narrow",
  ]),
];
