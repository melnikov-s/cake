/**
 * @vitest-environment jsdom
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type ProjectSettings,
  PROJECT_ICON_DATA_MAX_LENGTH,
} from "../../../src/contracts/application/application-data";
import { ProjectSettingsDialog } from "../../../src/renderer/components/project-settings-dialog";
import { applyWorktreeOperationCatalogUpdate } from "../../../src/renderer/reducers/WorktreeOperationReducer";
import type { Client } from "../../../src/renderer/client/Client";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

const projectPath = "/work/cake";

function renderProjectSettings(client: TestClientOverrides, settings = defaultProjectSettings()) {
  const rootFixture = createRendererStoreFixture({
    client,
    projects: [projectRecord({ path: projectPath, name: "Cake", settings })],
  });
  const store = rootFixture.root.projectSettingsStore;
  store.open(projectPath);
  const view = render(<ProjectSettingsDialog store={store} />);
  return {
    user: userEvent.setup(),
    store,
    root: rootFixture.root,
    models: rootFixture.models,
    [Symbol.dispose]() {
      view.unmount();
      rootFixture[Symbol.dispose]();
    },
  };
}

const setProjectSettings = () =>
  vi.fn<Client["workspaces"]["setProjectSettings"]>(async () => defaultApplicationState());

afterEach(cleanup);

describe("Project settings workflow", () => {
  it("loads, edits and clears the browser default URL without resetting it with worktree defaults", async () => {
    let persisted: ProjectSettings = {
      ...defaultProjectSettings(),
      browserDefaultUrl: "http://localhost:5173/",
    };
    const save = vi.fn<Client["workspaces"]["setProjectSettings"]>(async (_path, settings) => {
      persisted = settings;
      return defaultApplicationState();
    });
    {
      using fixture = renderProjectSettings(
        { workspaces: { setProjectSettings: save } },
        persisted,
      );
      const input = screen.getByRole("textbox", { name: "Home page" });
      expect(input).toHaveProperty("value", "http://localhost:5173/");
      await fixture.user.clear(input);
      await fixture.user.type(input, "  https://example.com/start  ");
      await fixture.user.click(screen.getByRole("button", { name: "Restore worktree defaults" }));
      expect(input).toHaveProperty("value", "  https://example.com/start  ");
      await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(persisted.browserDefaultUrl).toBe("https://example.com/start");
    }
    {
      using fixture = renderProjectSettings(
        { workspaces: { setProjectSettings: save } },
        persisted,
      );
      const input = screen.getByRole("textbox", { name: "Home page" });
      expect(input).toHaveProperty("value", "https://example.com/start");
      await fixture.user.clear(input);
      expect(input).toHaveProperty("placeholder", "https://www.google.com/");
      await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(persisted.browserDefaultUrl).toBe("");
    }
  });

  it("shows the home page for all projects while blank and rejects an address the browser cannot open", async () => {
    const save = setProjectSettings();
    using fixture = renderProjectSettings({ workspaces: { setProjectSettings: save } });
    act(() =>
      fixture.root.settingsStore.applyApplicationState(1, {
        ...defaultApplicationState(),
        browserHomeUrl: "https://all.example/",
      }),
    );
    const input = screen.getByRole("textbox", { name: "Home page" });
    expect(input).toHaveProperty("placeholder", "https://all.example/");
    await fixture.user.type(input, "mailto:me@example.com");
    expect(screen.getByRole("alert").textContent).toBe("The browser cannot open mailto: links.");
    expect(screen.getByRole("button", { name: "Save settings" })).toHaveProperty("disabled", true);
    await fixture.user.clear(input);
    await fixture.user.type(input, "localhost:3000");
    expect(screen.queryByRole("alert")).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0]![1].browserDefaultUrl).toBe("localhost:3000");
  });

  it("shows the merge queue model for all projects, replaces it and returns to it", async () => {
    const preset = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Careful",
      provider: "fixture",
      modelId: "careful",
      thinkingLevel: "high" as const,
      fastMode: false,
    };
    let inherited: ProjectSettings["mergeQueueModel"];
    let persisted: ProjectSettings = { ...defaultProjectSettings(), mergeCheckCommand: "true" };
    const save = vi.fn<Client["workspaces"]["setProjectSettings"]>(async (_path, settings) => {
      persisted = settings;
      return defaultApplicationState();
    });
    /** Saves the dialog after what the test does in it. */
    const edit = async (
      change: (
        select: HTMLSelectElement,
        user: ReturnType<typeof userEvent.setup>,
      ) => Promise<void>,
    ) => {
      using fixture = renderProjectSettings(
        { workspaces: { setProjectSettings: save } },
        persisted,
      );
      act(() =>
        fixture.root.settingsStore.applyApplicationState(1, {
          ...defaultApplicationState(),
          modelPresets: [preset],
          defaultModelPresetId: preset.id,
          utilityModel: { provider: "fixture", modelId: "small", thinkingLevel: "off" },
          ...(inherited ? { mergeQueueModel: inherited } : null),
        }),
      );
      await change(screen.getByRole("combobox", { name: "Agent model" }), fixture.user);
      await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };
    const shown = (select: HTMLSelectElement) => select.selectedOptions[0]?.textContent;

    await edit(async (select, user) => {
      expect(shown(select)).toBe("All projects (Careful)");
      await user.selectOptions(select, "Careful");
    });
    expect(persisted.mergeQueueModel).toEqual({ source: "preset", presetId: preset.id });

    inherited = { source: "utility" };
    // Other changes keep it.
    await edit(async (select) => expect(shown(select)).toBe("Careful"));
    expect(persisted.mergeQueueModel).toEqual({ source: "preset", presetId: preset.id });
    await edit(async (select, user) => {
      await user.selectOptions(select, "All projects (small)");
    });
    expect(persisted).not.toHaveProperty("mergeQueueModel");
  });

  it("saves edited Project Session instructions and closes the dialog", async () => {
    const save = setProjectSettings();
    using fixture = renderProjectSettings({ workspaces: { setProjectSettings: save } });

    const instructions = screen.getByRole("textbox", { name: "Project Session instructions" });
    await fixture.user.clear(instructions);
    await fixture.user.type(instructions, "  Prefer incremental changes.  ");
    await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save).toHaveBeenCalledWith(
      projectPath,
      expect.objectContaining({ customInstructions: "  Prefer incremental changes.  " }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("roundtrips Project Chat instructions separately while preserving exact session guidance and worktree resets", async () => {
    let persisted: ProjectSettings = {
      ...defaultProjectSettings(),
      customInstructions: "  Existing coding guidance.\n",
      projectChatInstructions: "Existing chat guidance.",
    };
    const save = vi.fn<Client["workspaces"]["setProjectSettings"]>(async (path, settings) => {
      expect(path).toBe(projectPath);
      persisted = settings;
      return {
        ...defaultApplicationState(),
        projects: [projectRecord({ path, settings })],
      };
    });
    {
      using fixture = renderProjectSettings(
        { workspaces: { setProjectSettings: save } },
        persisted,
      );
      const chat = screen.getByRole("textbox", { name: "Project Chat instructions" });
      const coding = screen.getByRole("textbox", { name: "Project Session instructions" });
      expect(chat).toHaveProperty("value", "Existing chat guidance.");
      expect(coding).toHaveProperty("value", "  Existing coding guidance.\n");
      expect(chat.getAttribute("aria-describedby")).toBe("project-chat-instructions-help");
      expect(
        screen.getByText(/Only for this project’s permanent Project Chat/).textContent,
      ).toContain("Never added to coding Project Sessions or global Cake Chat");
      await fixture.user.clear(chat);
      await fixture.user.type(chat, "  Discuss plans first.  ");
      await fixture.user.click(screen.getByRole("button", { name: "Restore worktree defaults" }));
      expect(chat).toHaveProperty("value", "  Discuss plans first.  ");
      await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    {
      using fixture = renderProjectSettings(
        { workspaces: { setProjectSettings: save } },
        persisted,
      );
      expect(screen.getByRole("textbox", { name: "Project Chat instructions" })).toHaveProperty(
        "value",
        "  Discuss plans first.  ",
      );
      expect(screen.getByRole("textbox", { name: "Project Session instructions" })).toHaveProperty(
        "value",
        "  Existing coding guidance.\n",
      );
      await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
    }
  });

  it("configures a pull-request worktree lifecycle, rejects a bad timeout and restores Git defaults", async () => {
    let persisted = defaultProjectSettings();
    const save = vi.fn<Client["workspaces"]["setProjectSettings"]>(async (_path, settings) => {
      persisted = settings;
      return defaultApplicationState();
    });
    {
      using fixture = renderProjectSettings(
        { workspaces: { setProjectSettings: save } },
        persisted,
      );
      const create = screen.getByRole("textbox", { name: "Worktree creation command" });
      const remove = screen.getByRole("textbox", { name: "Worktree removal command" });
      const timeout = screen.getByRole("textbox", { name: "Worktree command timeout in seconds" });
      const pullRequests = screen.getByRole("radio", { name: "Merge outside Cake" });
      // Blank commands are valid: they select the built-in Git operations shown as placeholders.
      expect(create).toHaveProperty("value", "");
      expect(create).toHaveProperty("placeholder", "git worktree add {checkoutPath} {branchName}");
      expect(remove).toHaveProperty("placeholder", "git worktree remove {checkoutPath}");
      expect(screen.getByRole("radio", { name: "Merge with Cake" })).toHaveProperty(
        "checked",
        true,
      );
      await fixture.user.click(pullRequests);
      expect(pullRequests).toHaveProperty("checked", true);
      await fixture.user.click(create);
      await fixture.user.paste("tree add {worktreeName} -b {branchName}");
      await fixture.user.click(remove);
      await fixture.user.paste("tree remove {worktreeName} {removeReason}");
      await fixture.user.click(screen.getByRole("textbox", { name: /^Setup commands/ }));
      await fixture.user.paste("pnpm install");
      await fixture.user.click(screen.getByRole("textbox", { name: /^Setup instructions/ }));
      await fixture.user.paste("Run pnpm install only when dependencies are needed.");
      await fixture.user.type(timeout, "soon");
      const submit = screen.getByRole("button", { name: "Save settings" });
      expect(submit).toHaveProperty("disabled", true);
      await fixture.user.clear(timeout);
      await fixture.user.type(timeout, "120");
      await fixture.user.click(submit);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    expect(persisted).toMatchObject({
      worktreeCreateCommand: "tree add {worktreeName} -b {branchName}",
      worktreeRemoveCommand: "tree remove {worktreeName} {removeReason}",
      worktreeSetupCommands: "pnpm install",
      worktreeSetupInstructions: "Run pnpm install only when dependencies are needed.",
      worktreeCommandTimeoutSeconds: 120,
      worktreeLanding: "pull-request",
    });
    {
      using fixture = renderProjectSettings(
        { workspaces: { setProjectSettings: save } },
        persisted,
      );
      expect(screen.getByRole("radio", { name: "Merge outside Cake" })).toHaveProperty(
        "checked",
        true,
      );
      expect(
        screen.getByRole("textbox", { name: "Worktree command timeout in seconds" }),
      ).toHaveProperty("value", "120");
      expect(screen.getByRole("textbox", { name: /^Setup commands/ })).toHaveProperty(
        "value",
        "pnpm install",
      );
      await fixture.user.click(screen.getByRole("button", { name: "Restore worktree defaults" }));
      await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    expect(persisted).toMatchObject({
      worktreeCreateCommand: "",
      worktreeRemoveCommand: "",
      worktreeCommandTimeoutSeconds: 0,
      worktreeLanding: "pull-request",
    });
  });

  it("saves the merge queue settings, always with a time limit, and hides them for merging outside Cake", async () => {
    const save = setProjectSettings();
    const setAutoMerge = vi.fn(async () => undefined);
    using fixture = renderProjectSettings({
      workspaces: { setProjectSettings: save },
      managedWorktrees: { setAutoMerge },
    });
    const field = (name: string) => screen.getByRole("textbox", { name });
    const submit = screen.getByRole("button", { name: "Save settings" });
    expect(field("Maximum wait in minutes")).toHaveProperty("value", "15");
    expect(field("Check time limit in minutes")).toHaveProperty("value", "60");
    const queue = () => screen.getByRole("switch", { name: "Use the merge queue" });
    expect(screen.queryByRole("group", { name: "Start batches" })).toBeNull();
    expect(queue().getAttribute("aria-checked")).toBe("false");
    expect(queue()).toHaveProperty("disabled", true);
    await fixture.user.type(field("Check command"), "pnpm test");
    await fixture.user.type(field("Command after merging"), " pnpm install ");
    expect(queue().getAttribute("aria-checked")).toBe("true");
    await fixture.user.click(screen.getByRole("switch", { name: "Auto-merge" }));
    await fixture.user.click(screen.getByRole("radio", { name: "When I start it" }));
    expect(field("Maximum wait in minutes")).toHaveProperty("disabled", true);
    await fixture.user.click(screen.getByRole("radio", { name: "Automatically" }));
    await fixture.user.clear(field("Maximum wait in minutes"));
    await fixture.user.type(field("Maximum wait in minutes"), "10");
    const trigger = field("Start early at this many ready sessions");
    expect(trigger).toHaveProperty("value", "5");
    expect(screen.queryByText(/Fewest sessions|Wait for at least/)).toBeNull();
    await fixture.user.clear(trigger);
    await fixture.user.type(trigger, "101");
    expect(screen.getByText("Up to 100 sessions, or empty for off")).toBeTruthy();
    expect(submit).toHaveProperty("disabled", true);
    await fixture.user.clear(trigger);
    await fixture.user.type(trigger, "2");
    expect(submit).toHaveProperty("disabled", false);
    for (const invalid of ["0", "x"]) {
      await fixture.user.clear(field("Check time limit in minutes"));
      expect(submit).toHaveProperty("disabled", true);
      await fixture.user.type(field("Check time limit in minutes"), invalid);
      expect(submit).toHaveProperty("disabled", true);
    }
    await fixture.user.click(screen.getByRole("radio", { name: "Merge outside Cake" }));
    expect(screen.queryByRole("textbox", { name: "Check command" })).toBeNull();
    expect(submit).toHaveProperty("disabled", false);
    await fixture.user.click(screen.getByRole("radio", { name: "Merge with Cake" }));
    await fixture.user.clear(field("Check time limit in minutes"));
    await fixture.user.type(field("Check time limit in minutes"), "15");
    await fixture.user.click(submit);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save.mock.calls[0]?.[1]).toMatchObject({
      mergeQueueEnabled: true,
      mergeBatchStart: "automatic",
      mergeCheckCommand: "pnpm test",
      afterMergeCommand: "pnpm install",
      mergeBatchMinutes: 10,
      mergeBatchTriggerSessions: 2,
      mergeCheckTimeoutSeconds: 900,
    });
    expect(setAutoMerge).toHaveBeenCalledExactlyOnceWith(projectPath, true, expect.anything());
    // The first batch already follows the settings that were saved with it.
    expect(save.mock.invocationCallOrder[0]!).toBeLessThan(
      setAutoMerge.mock.invocationCallOrder[0]!,
    );
  });

  it("switches the queue off without its command, and Auto-merge off before the other settings", async () => {
    const save = setProjectSettings();
    const setAutoMerge = vi.fn(async () => undefined);
    using fixture = renderProjectSettings({
      workspaces: { setProjectSettings: save },
      managedWorktrees: { setAutoMerge },
    });
    act(() =>
      applyWorktreeOperationCatalogUpdate(fixture.models.worktreeOperations, {
        operations: [],
        autoMergeProjects: [{ projectPath, enabled: true, epoch: "1", status: "" }],
      }),
    );
    const submitSettings = () =>
      fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
    act(() => fixture.store.open(projectPath));
    const command = screen.getByRole("textbox", { name: "Check command" });
    await fixture.user.type(command, "pnpm test");
    await fixture.user.click(screen.getByRole("radio", { name: "When I start it" }));
    await fixture.user.click(screen.getByRole("switch", { name: "Use the merge queue" }));
    expect(screen.queryByRole("group", { name: "Start batches" })).toBeNull();
    await submitSettings();
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]?.[1]).toMatchObject({
      mergeCheckCommand: "pnpm test",
      mergeQueueEnabled: false,
      mergeBatchStart: "manual",
    });
    expect(setAutoMerge).not.toHaveBeenCalled();

    act(() => fixture.store.open(projectPath));
    await fixture.user.click(screen.getByRole("switch", { name: "Auto-merge" }));
    await submitSettings();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(setAutoMerge).toHaveBeenCalledExactlyOnceWith(projectPath, false, expect.anything());
    expect(setAutoMerge.mock.invocationCallOrder[0]!).toBeLessThan(
      save.mock.invocationCallOrder[1]!,
    );
  });

  it("saves who manages merges on its own, before the other settings, and only when it changed", async () => {
    const calls: unknown[] = [];
    const setMergeManager = vi.fn(async (path: string, sessionId: string | null) => {
      calls.push([path, sessionId]);
    });
    const save = vi.fn<Client["workspaces"]["setProjectSettings"]>(async () => {
      calls.push("settings");
      return defaultApplicationState();
    });
    const rootFixture = createRendererStoreFixture({
      client: { workspaces: { setProjectSettings: save }, managedWorktrees: { setMergeManager } },
      projects: [
        {
          ...projectRecord({
            path: projectPath,
            settings: { ...defaultProjectSettings(), mergeCheckCommand: "pnpm test" },
          }),
          mergeManagerSessionId: "old-manager",
        },
      ],
      sessions: [
        sessionSummary({ sessionId: "reviewer", title: "Reviewer", projectPath }),
        sessionSummary({ sessionId: "old-manager", projectPath, resolved: true }),
        sessionSummary({ sessionId: "elsewhere", title: "Elsewhere", projectPath: "/other" }),
      ],
    });
    using _root = rootFixture;
    applyWorktreeOperationCatalogUpdate(rootFixture.models.worktreeOperations, {
      operations: [],
      autoMergeProjects: [{ projectPath, enabled: true, epoch: "1", status: "" }],
    });
    const store = rootFixture.root.projectSettingsStore;
    const user = userEvent.setup();
    store.open(projectPath);
    render(<ProjectSettingsDialog store={store} />);
    const select = () => screen.getByRole("combobox", { name: "Merge manager" });
    expect([...select().querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "None",
      "Closed session",
      "Reviewer",
    ]);
    expect(select()).toHaveProperty("value", "old-manager");
    const describedBy = () =>
      select()
        .getAttribute("aria-describedby")!
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    expect(describedBy()).toContain("This session is closed, so nothing merges by itself.");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls).toEqual(["settings"]);

    act(() => store.open(projectPath));
    setMergeManager.mockRejectedValueOnce(new Error("The merge manager has to be open."));
    await user.selectOptions(select(), "Reviewer");
    expect(describedBy()).toContain("ask it to schedule a repeating check-in");
    const minutes = screen.getByRole("textbox", { name: "Maximum wait in minutes" });
    expect(minutes).toHaveProperty("disabled", true);
    expect(screen.getByText("Not used while a merge manager decides.")).toBeTruthy();
    const command = screen.getByRole("textbox", { name: "Check command" });
    await user.clear(command);
    expect(describedBy()).toContain("A merge manager needs a check command.");
    expect(screen.getByRole("button", { name: "Save settings" })).toHaveProperty("disabled", true);
    await user.type(command, "pnpm test");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "The merge manager has to be open.",
    );
    expect(calls).toEqual(["settings"]);
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls).toEqual(["settings", [projectPath, "reviewer"], "settings"]);

    act(() => store.open(projectPath));
    await user.selectOptions(select(), "None");
    expect(screen.getByRole("textbox", { name: "Maximum wait in minutes" })).toHaveProperty(
      "disabled",
      false,
    );
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(calls.at(-2)).toEqual([projectPath, null]));
  });

  it("keeps the Project Chat draft visible on save failure and permits retry", async () => {
    const save = setProjectSettings().mockRejectedValueOnce(new Error("Storage unavailable"));
    using fixture = renderProjectSettings({ workspaces: { setProjectSettings: save } });
    const chat = screen.getByRole("textbox", { name: "Project Chat instructions" });
    await fixture.user.type(chat, "Keep this draft.");
    await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Storage unavailable");
    expect(chat).toHaveProperty("value", "Keep this draft.");
    await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("rejects a non-image selection without replacing the generated icon", async () => {
    const save = setProjectSettings();
    using fixture = renderProjectSettings({
      filesystem: {
        chooseAttachments: async () => [{ kind: "file", name: "icon.svg", path: "/work/icon.svg" }],
      },
      workspaces: { setProjectSettings: save },
    });
    await fixture.user.click(screen.getByRole("button", { name: "Choose icon…" }));
    expect(await screen.findByText("Choose a PNG, JPEG, GIF, or WebP image")).toBeDefined();
    expect(screen.getByText("Generated from the project name")).toBeDefined();
    expect(screen.queryByText("Custom icon")).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]?.[1]).not.toHaveProperty("icon");
  });

  it.each([
    {
      name: "a non-image file",
      selection: [{ kind: "file", name: "icon.svg", path: "/work/icon.svg" }],
      error: "Choose a PNG, JPEG, GIF, or WebP image",
    },
    {
      name: "an unsupported image type",
      selection: [{ kind: "image", name: "icon.svg", mimeType: "image/svg+xml", data: "aWNvbg==" }],
      error: "Choose a PNG, JPEG, GIF, or WebP image",
    },
    {
      name: "an oversized image",
      selection: [
        {
          kind: "image",
          name: "large.png",
          mimeType: "image/png",
          data: "a".repeat(PROJECT_ICON_DATA_MAX_LENGTH + 1),
        },
      ],
      error: "Icons must be smaller than 750 KB",
    },
  ] satisfies Array<{
    name: string;
    selection: Awaited<ReturnType<Client["filesystem"]["chooseAttachments"]>>;
    error: string;
  }>)(
    "rejects $name without replacing a previously selected icon",
    async ({ selection, error }) => {
      const save = setProjectSettings();
      const chooseAttachments = vi
        .fn<Client["filesystem"]["chooseAttachments"]>()
        .mockResolvedValueOnce([
          { kind: "image", name: "cake.png", mimeType: "image/png", data: "aWNvbg==" },
        ])
        .mockResolvedValueOnce(selection);
      using fixture = renderProjectSettings({
        filesystem: { chooseAttachments },
        workspaces: { setProjectSettings: save },
      });
      await fixture.user.click(screen.getByRole("button", { name: "Choose icon…" }));
      expect(await screen.findByText("Custom icon")).toBeDefined();
      await fixture.user.click(screen.getByRole("button", { name: "Choose icon…" }));
      expect(await screen.findByText(error)).toBeDefined();
      expect(screen.getByText("Custom icon")).toBeDefined();
      expect(save).not.toHaveBeenCalled();
      await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(save).toHaveBeenCalledWith(
        projectPath,
        expect.objectContaining({ icon: { mimeType: "image/png", data: "aWNvbg==" } }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    },
  );

  it("shows a selected custom icon and persists it", async () => {
    const save = setProjectSettings();
    const chooseAttachments = vi.fn<Client["filesystem"]["chooseAttachments"]>(async () => [
      { kind: "image", name: "cake.png", mimeType: "image/png", data: "aWNvbg==" },
    ]);
    using fixture = renderProjectSettings({
      filesystem: { chooseAttachments },
      workspaces: { setProjectSettings: save },
    });

    await fixture.user.click(screen.getByRole("button", { name: "Choose icon…" }));
    expect(await screen.findByText("Custom icon")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save).toHaveBeenCalledWith(
      projectPath,
      expect.objectContaining({ icon: { mimeType: "image/png", data: "aWNvbg==" } }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
  it("renames only the display name while keeping the folder fixed and preserving unrelated settings and external choice", async () => {
    const save = setProjectSettings();
    const initial = {
      ...defaultProjectSettings(),
      worktreeLanding: "pull-request" as const,
      customInstructions: "Keep exact guidance.",
      projectChatInstructions: "Chat guidance.",
      worktreeSetupCommands: "pnpm build",
      browserDefaultUrl: "http://localhost:3000",
    };
    using fixture = renderProjectSettings({ workspaces: { setProjectSettings: save } }, initial);
    expect(screen.getByText(projectPath)).toBeDefined();
    expect(screen.getByText("Registered folder can’t be changed here.")).toBeDefined();
    expect(screen.queryByRole("textbox", { name: "Project folder" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Merge outside Cake" })).toHaveProperty(
      "checked",
      true,
    );
    const name = screen.getByRole("textbox", { name: "Project name" });
    await fixture.user.clear(name);
    await fixture.user.type(name, "Cake desktop");
    await fixture.user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save).toHaveBeenCalledWith(
      projectPath,
      expect.objectContaining(initial),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      "Cake desktop",
    );
  });

  it("cancels a name and icon draft without changing the persisted identity", async () => {
    const save = setProjectSettings();
    using fixture = renderProjectSettings({
      workspaces: { setProjectSettings: save },
      filesystem: {
        chooseAttachments: async () => [
          { kind: "image", name: "draft.png", mimeType: "image/png", data: "ZHJhZnQ=" },
        ],
      },
    });
    await fixture.user.type(screen.getByRole("textbox", { name: "Project name" }), " draft");
    await fixture.user.click(screen.getByRole("button", { name: "Choose icon…" }));
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
    await act(() => fixture.store.open(projectPath));
    expect(fixture.store.identity.name).toBe("Cake");
    expect(fixture.store.identity.icon).toBeUndefined();
    expect(save).not.toHaveBeenCalled();
  });
});
