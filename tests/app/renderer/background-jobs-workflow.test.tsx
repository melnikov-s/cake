/** @vitest-environment jsdom */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, vi } from "vitest";
import type {
  BackgroundJob,
  BackgroundJobCommand,
} from "../../../src/contracts/conversations/background-work";
import type { MergeAgentRun } from "../../../src/contracts/worktrees/merge-queue-work";
import { ConversationNavigator } from "../../../src/renderer/components/conversation-navigator";
import { ProjectConversationSurface } from "../../../src/renderer/components/project-conversation-surface";
import { applySessionCatalogGroupUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import { applyWorktreeOperationCatalogUpdate } from "../../../src/renderer/reducers/WorktreeOperationReducer";
import { applyConversationSnapshot } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const sessionId = "10000000-0000-4000-8000-000000000020";
const projectPath = "/project";
const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000 - 1_000;

const suite = (): BackgroundJob => ({
  id: "suite",
  description: "Run the full Electron suite",
  state: "running",
  since: minutesAgo(53),
  hasOutput: true,
});
const captures = (): BackgroundJob => ({
  id: "captures",
  description: "Capture the composer screenshots",
  state: "queued",
  since: minutesAgo(26),
  hasOutput: true,
});

const script = "set -e\nfor check in lint test; do\n  pnpm $check\ndone > ```out```.txt";

/** One delegated session that waits for these jobs: its row in the sidebar and its open chat. */
function setup(jobs: readonly BackgroundJob[]) {
  const summary = (current: readonly BackgroundJob[]) =>
    Object.assign(
      sessionSummary({ sessionId, title: "Undo bug", projectPath, purpose: "delegated" }),
      { waitingForBackground: current.length > 0, backgroundJobs: current },
    );
  const readBackgroundJob = vi.fn(async (_: { sessionId: string; jobId: string }) => ({
    text: "[611/1184] undo.spec.ts",
  }));
  const readBackgroundJobCommand = vi.fn(
    async (_: { jobId: string }): Promise<BackgroundJobCommand> => ({ text: script }),
  );
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: projectPath })],
    sessions: [summary(jobs)],
    client: {
      projectSessions: {
        open: async () => undefined,
        readBackgroundJob,
        readBackgroundJobCommand,
      },
    },
  });
  const session = fixture.root.sessionRegistry.load(sessionId, projectPath);
  const showOutputTimes = (backgroundOutput: Record<string, number>) =>
    applyConversationSnapshot(session.model, {
      sessionId,
      sessionFile: `${projectPath}/${sessionId}.jsonl`,
      parts: [{ id: "request", kind: "text", role: "user", text: "Fix undo", status: "complete" }],
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      diagnostics: [],
      commands: [],
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
      backgroundOutput,
    });
  showOutputTimes({});
  fixture.root.navigationStore.selectProjectSession(sessionId);
  fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
  fixture.root.sessionLayoutStore.showSession(sessionId);
  const view = render(
    <StoreProvider store={fixture.root}>
      <ConversationNavigator projectPath={projectPath} />
      <ProjectConversationSurface />
    </StoreProvider>,
  );
  const row = () =>
    view.container.querySelector<HTMLElement>('[data-slot="conversation-navigator-row"]')!;
  return {
    readBackgroundJob,
    readBackgroundJobCommand,
    user: userEvent.setup(),
    lines: () =>
      screen.queryAllByRole("listitem").filter((item) => item.dataset.slot === "background-job"),
    /** The button for all background activity, in the message box. */
    activity: () => screen.queryByRole("button", { name: /^\d+ (working|queued)/ }),
    /** The dots of the first line and the sidebar row. */
    gray: () =>
      [document.querySelector('[data-slot="background-job"]'), row()].map((place) =>
        place!
          .querySelector(".session-status, .rounded-full.shrink-0")!
          .classList.contains("bg-muted-foreground"),
      ),
    detail: () => row().querySelector<HTMLElement>('[data-slot="session-detail"]'),
    reason: () => row().querySelector<HTMLElement>('[data-slot="background-job-reason"]'),
    showOutputTimes: (times: Record<string, number>) => act(() => showOutputTimes(times)),
    publish: (...next: BackgroundJob[]) =>
      act(() =>
        applySessionCatalogGroupUpdate(
          fixture.models.sessionCatalog,
          { projectPath, resolved: false },
          { _tag: "Event", revision: 1, event: { _tag: "Upserted", session: summary(next) } },
        ),
      ),
    /** What Cake runs for the session in the merge batch that it repairs. */
    showMergeRun: (run?: MergeAgentRun) =>
      act(() =>
        applyWorktreeOperationCatalogUpdate(fixture.models.worktreeOperations, {
          operations: [],
          autoMergeProjects: [],
          autoMergeRequests: [],
          landingHolds: [],
          mergeQueueWork: [
            {
              projectPath,
              unfinished: [],
              abandoned: [],
              workers: [
                {
                  sessionId,
                  projectPath,
                  role: "repair-batch",
                  task: "Repairing the merge check",
                  since: minutesAgo(20),
                  ...(run ? { run } : null),
                },
              ],
            },
          ],
        }),
      ),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

it("shows the same jobs in the chat, its activity and the sidebar until the last one ends", async () => {
  using view = setup([suite(), captures()]);
  expect(view.lines().map((line) => line.textContent?.trim())).toEqual([
    expect.stringMatching(/^Run the full Electron suite.*Running 53 min$/),
    expect.stringMatching(/^Capture the composer screenshots.*Queued 26 min$/),
  ]);
  expect(view.activity()?.getAttribute("aria-label")).toBe("1 working, 1 queued");
  await view.user.click(view.activity()!);
  expect(
    within(screen.getByRole("region", { name: "Working now" }))
      .getAllByRole("button", { name: /^Show background job:/ })
      .map((row) => row.textContent),
  ).toEqual([
    "Run the full Electron suiteRunning 53 min",
    "Capture the composer screenshotsQueued 26 min",
  ]);
  expect(view.reason()?.textContent).toBe("1 running, 1 queued, 53 min");
  expect(view.detail()?.textContent).toBe(
    "Run the full Electron suite; Capture the composer screenshots",
  );
  expect(view.reason()?.dataset.tooltip).toBe(
    "Run the full Electron suite, running 53 min\nCapture the composer screenshots, queued 26 min",
  );

  view.publish(suite());
  expect(view.lines()).toHaveLength(1);
  expect(view.reason()?.textContent).toBe("Running 53 min");
  expect(view.detail()?.textContent).toBe("Run the full Electron suite");

  view.publish();
  expect(view.lines()).toEqual([]);
  expect(view.activity()).toBeNull();
  expect(view.reason()).toBeNull();
  expect(view.detail()).toBeNull();
});

it("shows in the agent of a merge batch what Cake runs for it, until that ends", () => {
  using view = setup([]);
  view.showMergeRun({
    id: "run",
    command: "pnpm test:unit row.test.ts",
    targetBranch: "main",
    sessionIds: [],
    repeats: "failed-tests",
    startedAt: minutesAgo(5),
  });
  expect(view.lines().map((line) => line.textContent?.trim())).toEqual([
    expect.stringMatching(/^Failed tests on main alone.*Running 5 min$/),
  ]);
  expect(view.activity()?.getAttribute("aria-label")).toBe("1 working");
  expect(view.reason()?.textContent).toBe("Running 5 min");
  expect(view.detail()?.textContent).toBe("Failed tests on main alone");
  // Stop would end nothing: the command is not the session's own.
  expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();

  view.showMergeRun();
  expect(view.lines()).toEqual([]);
  expect(view.activity()).toBeNull();
  expect(view.reason()).toBeNull();

  view.publish(suite());
  expect(screen.getByRole("button", { name: /^Stop/ })).toBeTruthy();
});

it("shows a gray dot everywhere while every job is queued", () => {
  using view = setup([captures()]);
  expect(view.reason()?.textContent).toBe("Queued 26 min");
  expect(view.detail()?.textContent).toBe("Capture the composer screenshots");
  expect(view.gray()).toEqual([true, true]);
  expect(view.activity()?.getAttribute("aria-label")).toBe("1 queued");
  view.publish(suite(), captures());
  expect(view.gray()).toEqual([false, false]);
});

it("says only that work goes on when the integration gives no details", () => {
  using view = setup([{ id: "background", state: "running" }]);
  const [line] = view.lines();
  expect(line?.textContent?.trim()).toBe("Background workRunning");
  expect(within(line!).queryByRole("button")).toBeNull();
  expect(view.reason()?.textContent).toBe("Background work");
  expect(view.detail()).toBeNull();
});

it("reads the output of an opened job again only when it grew, and forgets it when closed", async () => {
  using view = setup([suite(), captures()]);
  expect(view.readBackgroundJob).not.toHaveBeenCalled();
  await view.user.click(within(view.lines()[0]!).getByRole("button"));
  const output = await screen.findByRole("group", {
    name: "Output of Run the full Electron suite",
  });
  await waitFor(() => expect(output.textContent).toContain("[611/1184] undo.spec.ts"));
  expect(view.readBackgroundJob).toHaveBeenCalledTimes(1);
  expect(view.readBackgroundJob.mock.calls[0]?.[0]).toMatchObject({ sessionId, jobId: "suite" });

  view.showOutputTimes({ captures: Date.now() });
  expect(view.readBackgroundJob).toHaveBeenCalledTimes(1);
  view.readBackgroundJob.mockResolvedValue({ text: "[612/1184] <b>redo</b>" });
  view.showOutputTimes({ suite: Date.now() });
  await waitFor(() => expect(output.textContent).toContain("[612/1184] <b>redo</b>"));
  expect(view.lines()[0]?.textContent).toMatch(/Last output \d+ s ago/);

  await view.user.click(within(view.lines()[0]!).getAllByRole("button")[0]!);
  expect(screen.queryByRole("group", { name: /^Output of/ })).toBeNull();
  view.showOutputTimes({ suite: Date.now() + 1 });
  expect(view.readBackgroundJob).toHaveBeenCalledTimes(2);
});

it("says so when Cake can’t read the output", async () => {
  using view = setup([suite()]);
  view.readBackgroundJob.mockRejectedValue(new Error("Permission denied: /private/path"));
  await view.user.click(within(view.lines()[0]!).getByRole("button"));
  expect(
    (await screen.findByText("Cake can’t read this output.")).closest("[role=group]"),
  ).toBeTruthy();
  expect(screen.queryByText(/private/)).toBeNull();
});

it("shows the exact command above the output, and reads it only once", async () => {
  using view = setup([{ ...suite(), runs: "command" }]);
  const [line] = view.lines();
  expect(line?.textContent).not.toContain("set -e");
  await view.user.click(within(line!).getByRole("button"));
  const command = await screen.findByRole("group", {
    name: "Command of Run the full Electron suite",
  });
  const output = screen.getByRole("group", { name: "Output of Run the full Electron suite" });
  expect(command.querySelector("pre")?.textContent).toBe(script);
  await waitFor(() => expect(output.textContent).toContain("[611/1184] undo.spec.ts"));
  expect(command.compareDocumentPosition(output)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(within(command).getByText("Command")).toBeTruthy();
  expect(within(output).getByText("Output")).toBeTruthy();

  await view.user.click(within(command).getByRole("button", { name: "Copy command" }));
  expect(await navigator.clipboard.readText()).toBe(script);

  view.showOutputTimes({ suite: Date.now() });
  await waitFor(() => expect(view.readBackgroundJob).toHaveBeenCalledTimes(2));
  expect(view.readBackgroundJobCommand).toHaveBeenCalledTimes(1);
});

it("keeps the command of a job whose output is empty or can’t be read", async () => {
  using view = setup([{ ...suite(), runs: "command" }]);
  view.readBackgroundJob.mockResolvedValue({ text: "" });
  await view.user.click(within(view.lines()[0]!).getByRole("button"));
  await screen.findByText("No output yet");
  expect(screen.queryByText("Output")).toBeNull();
  view.readBackgroundJob.mockRejectedValue(new Error("Permission denied"));
  view.showOutputTimes({ suite: Date.now() });
  await screen.findByText("Cake can’t read this output.");
  expect(view.lines()[0]?.querySelector("pre")?.textContent).toBe(script);
});

it("opens an agent without output to its task, and says when the text was cut off", async () => {
  using view = setup([
    { id: "review", description: "Review the change", state: "running", runs: "task" },
  ]);
  view.readBackgroundJobCommand.mockResolvedValue({ text: "x".repeat(16_000), cut: true });
  await view.user.click(within(view.lines()[0]!).getByRole("button"));
  const task = await screen.findByRole("group", { name: "Task of Review the change" });
  expect(within(task).getByText("Cut off after 16,000 characters")).toBeTruthy();
  expect(screen.queryByRole("group", { name: /^Output of/ })).toBeNull();
  expect(view.readBackgroundJob).not.toHaveBeenCalled();
});

it("shows output with Markdown and links of its own exactly as printed", async () => {
  using view = setup([suite()]);
  const printed = [
    "# Report",
    "```md",
    "cake://artifact/report-1 and src/app.ts:12",
    "![shot](./shots/undo.png) [notes](docs/notes.md) cake://session/abc",
    "\\(x\\) $$y$$ **bold** <b>tag</b>",
    "```",
    "  indented",
  ].join("\n");
  view.readBackgroundJob.mockResolvedValue({ text: printed });
  await view.user.click(within(view.lines()[0]!).getByRole("button"));
  const output = await screen.findByRole("group", {
    name: "Output of Run the full Electron suite",
  });
  await waitFor(() => expect(output.querySelector("pre")?.textContent).toBe(printed));
  await view.user.click(within(output).getByRole("button", { name: "Copy output" }));
  expect(await navigator.clipboard.readText()).toBe(printed);

  view.readBackgroundJob.mockResolvedValue({ text: `${printed}\n\n\`\`\`\ncake://artifact/two` });
  view.showOutputTimes({ suite: Date.now() });
  await waitFor(() =>
    expect(output.querySelector("pre")?.textContent).toBe(
      `${printed}\n\n\`\`\`\ncake://artifact/two`,
    ),
  );
});
