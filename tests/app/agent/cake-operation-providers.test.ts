import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCakeSessionRuntime,
  type CakeSessionRuntime,
  type CakeSessionRuntimeOptions,
} from "../../../src/services/pi/runtime/cake-session-runtime";
import {
  projectCakeOperations,
  coordinatorCakeOperations,
} from "../../../src/layers/AgentOperations";
import { configureCakeSessionRuntime } from "../../../src/layers/CakeOperations";
import type { InterviewRecord } from "../../../src/contracts/interviews/interview";
import type {
  ProjectCakeOperations,
  CoordinatorCakeOperations,
} from "../../../src/contracts/agent/cake-operation-api";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { globalArtifactOperationContracts } from "../../../src/contracts/artifacts/global-artifact-control";
import { unusedTemplate } from "../helpers/unusedTemplate";

const directories: string[] = [];
const runtimes: CakeSessionRuntime[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const runtime of runtimes.splice(0)) await runtime.dispose();
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const options = (cwd: string): CakeSessionRuntimeOptions => ({
  cwd,
  agentDir: join(cwd, "agent"),
  sessionDir: join(cwd, "sessions"),
  newSession: true,
  initialConfiguration: {
    provider: "openai",
    modelId: "gpt-4o",
    thinkingLevel: "off",
    fastMode: false,
  },
  requestUi: async () => undefined,
  onEvent: () => undefined,
});

const bridge = (): Required<Parameters<ProjectCakeOperations>[0]> => ({
  host: { appendEntry: vi.fn() },
  api: vi.fn(() => {
    throw new Error("The session is not ready");
  }),
  sessionId: () => undefined,
  publishSnapshot: async () => undefined,
  getAvailableOfType: async () => [],
  resolveWidgetTemplate: unusedTemplate,
});

const context = {
  signal: new AbortController().signal,
  toolCallId: "fixture",
  runtime: { sessionId: "fixture", assistantEntryId: "assistant" },
};

describe("Backend-owned Cake operation composition", () => {
  it("assembles domain operations before the live session API exists", async () => {
    const callbacks = bridge();
    const registry = new CakeOperationRegistry(
      projectCakeOperations({ cwd: "/workspace" })(callbacks),
    );
    expect(callbacks.api).not.toHaveBeenCalled();
    expect(registry.operationHelp("session.info")).toContain("sessionFile");
    expect(registry.operationHelp("interview.open")).toContain("responseSchema");
    expect(registry.operationHelp("artifacts.create")).toContain("durable");
    expect(registry.operationHelp("sessions.create-child")).toBeUndefined();
    expect(registry.availableTopics().has("workflows")).toBe(false);
    for (const command of ["workflows.propose", "workflows.start", "workflows.authoring"]) {
      expect(registry.operationHelp(command)).toBeUndefined();
      expect((await registry.invoke({ command, input: {} }, context)).text).toContain(
        "Unknown Cake command",
      );
    }
    expect(callbacks.api).not.toHaveBeenCalled();
  });

  it("discovers the same typed global artifact commands in Project Sessions and the permanent coordinator", async () => {
    const expected = globalArtifactOperationContracts.map((operation) => operation.command);
    const project = new CakeOperationRegistry(
      projectCakeOperations({ cwd: "/workspace" })(bridge()),
    );
    const invoke = vi.fn(async () => ({ ready: [12], blocked: [13] }));
    const coordinator = new CakeOperationRegistry(
      coordinatorCakeOperations({
        cwd: "/home/user",
        globalControl: { tools: [], invoke },
        allowedCakeOperations: expected,
      })({
        sessionId: "cake-chat",
        resolveModel: () => ({
          provider: "p",
          modelId: "m",
          thinkingLevel: "off",
          fastMode: false,
        }),
        setModel: async () => {},
        info: async () => ({}),
        usage: async () => ({}),
        contextStatus: async () => ({}),
        resolveWidgetTemplate: unusedTemplate,
      }),
    );
    for (const command of expected) {
      expect(project.operationHelp(command)).toBeDefined();
      expect(coordinator.operationHelp(command)).toBeDefined();
    }
    expect(coordinator.operationHelp("artifacts.tools")).toContain("schema");
    const result = await coordinator.invoke(
      {
        command: "artifacts.call",
        input: { lineageId: "pr-dashboard", name: "readiness", input: {} },
      },
      context,
    );
    expect(result.details).toMatchObject({ result: { ready: [12], blocked: [13] } });
    expect(invoke).toHaveBeenCalledWith(
      {
        name: "artifacts.call",
        arguments: { lineageId: "pr-dashboard", name: "readiness", input: {} },
      },
      expect.any(AbortSignal),
    );
  });

  it("gives sessions and permanent chats the usage of every plan", async () => {
    const plans = [
      {
        id: "openai-codex",
        name: "Codex",
        readAt: "2026-12-27T03:00:00.000Z",
        status: "read" as const,
        limits: [{ name: "Week", usedPercent: 64 }],
      },
    ];
    const planUsage = vi.fn(async () => plans);
    const session = projectCakeOperations({ cwd: "/workspace", planUsage })(bridge());
    const chat = coordinatorCakeOperations({
      cwd: "/home/user",
      planUsage,
      globalControl: { tools: [], invoke: async () => ({}) },
    })({
      sessionId: "cake-chat",
      resolveModel: () => ({ provider: "p", modelId: "m", thinkingLevel: "off", fastMode: false }),
      setModel: async () => {},
      info: async () => ({}),
      usage: async () => ({}),
      contextStatus: async () => ({}),
      resolveWidgetTemplate: unusedTemplate,
    });
    for (const operations of [session, chat]) {
      const result = await new CakeOperationRegistry(operations).invoke(
        { command: "models.plan-usage" },
        context,
      );
      expect(result.details).toMatchObject({ result: { plans } });
    }
    expect(planUsage).toHaveBeenCalledTimes(2);
  });

  it("preserves read-only auxiliary trimming and separately granted parent controls", () => {
    const registry = new CakeOperationRegistry(
      projectCakeOperations({
        cwd: "/workspace",
        auxiliary: true,
        tools: ["read"],
        allowedCakeOperations: ["session.info", "artifacts.create"],
        sessionControl: {
          tools: [
            {
              command: "app.state",
              topic: "app",
              summary: "Parent state",
              parameters: { type: "object" },
            },
          ],
          invoke: async () => ({ parent: true }),
        },
      })(bridge()),
    );
    expect(registry.definitions().map((operation) => operation.command)).toEqual([
      "session.info",
      "app.state",
    ]);
  });

  it("preserves an explicit shared to-do and interview control allowlist", async () => {
    const list = vi.fn(async () => ({ items: [], total: 0, offset: 0, nextOffset: null }));
    const unavailable = async () => {
      throw new Error("Unexpected mutation");
    };
    const registry = new CakeOperationRegistry(
      projectCakeOperations({
        cwd: "/workspace",
        auxiliary: true,
        tools: ["cake"],
        allowBlockingUserInput: true,
        allowedCakeOperations: [
          "interview.open",
          "todos.list",
          "todos.read",
          "todos.create",
          "todos.update",
          "todos.update-many",
          "todos.select",
          "todos.snooze",
          "todos.unsnooze",
        ],
        projectTodos: {
          select: unavailable,
          list,
          read: unavailable,
          create: unavailable,
          update: unavailable,
          updateMany: unavailable,
        },
      })(bridge()),
    );
    expect(
      registry
        .definitions()
        .map((operation) => operation.command)
        .sort(),
    ).toEqual([
      "interview.open",
      "todos.create",
      "todos.list",
      "todos.read",
      "todos.select",
      "todos.snooze",
      "todos.unsnooze",
      "todos.update",
      "todos.update-many",
    ]);
    await registry.invoke({ command: "todos.list", input: {} }, context);
    expect(list).toHaveBeenCalledOnce();
    expect(
      (await registry.invoke({ command: "sessions.send", input: {} }, context)).text,
    ).toContain("Unknown Cake command");
  });

  it.each([
    { label: "read-only worker", tools: ["read"], allowBlockingUserInput: false, allowed: false },
    {
      label: "mutation worker",
      tools: ["read", "bash", "edit", "write"],
      allowBlockingUserInput: false,
      allowed: false,
    },
    { label: "Discussion sidecar", tools: ["read"], allowBlockingUserInput: true, allowed: true },
  ])(
    "grants blocking interview input only to the $label profile",
    ({ tools, allowBlockingUserInput, allowed }) => {
      const registry = new CakeOperationRegistry(
        projectCakeOperations({
          cwd: "/workspace",
          auxiliary: true,
          tools,
          allowBlockingUserInput,
        })(bridge()),
      );
      expect(Boolean(registry.operationHelp("interview.open"))).toBe(allowed);
      if (allowed) {
        expect(registry.operationHelp("artifacts.create")).toBeUndefined();
        expect(registry.operationHelp("settings.get")).toBeUndefined();
      }
    },
  );

  it("composes coordinator model control through injected callbacks and its allowlist", async () => {
    const model = {
      provider: "fixture",
      modelId: "fixture",
      thinkingLevel: "off" as const,
      fastMode: false,
    };
    const resolveModel = vi.fn(() => model);
    const setModel = vi.fn(async () => undefined);
    const configured = configureCakeSessionRuntime({
      ...options("/workspace"),
      globalControl: { tools: [], invoke: async () => ({}) },
      allowedCakeOperations: ["session.set-model"],
    });
    if (!configured.coordinator) throw new Error("Expected coordinator composition");
    const registry = new CakeOperationRegistry(
      configured.coordinator.operations({
        sessionId: "coordinator",
        resolveModel,
        setModel,
        info: async () => ({}),
        usage: async () => ({}),
        contextStatus: async () => ({}),
        resolveWidgetTemplate: unusedTemplate,
      }),
    );
    expect(registry.definitions().map((operation) => operation.command)).toEqual([
      "session.set-model",
    ]);
    const result = await registry.invoke(
      { command: "session.set-model", input: { model: "Sol" } },
      context,
    );
    expect(resolveModel).toHaveBeenCalledWith("Sol");
    expect(setModel).toHaveBeenCalledWith(model);
    expect(result.details).toMatchObject({ result: model });
  });

  it("resolves Cake Chat's omitted-model subagents as subagent launches", async () => {
    const model = {
      provider: "anthropic",
      modelId: "claude-sonnet",
      thinkingLevel: "medium" as const,
      fastMode: true,
    };
    const resolveModel = vi.fn(() => model);
    const start = vi.fn(async () => ({ status: "running" }));
    const unused = async () => ({});
    const configured = configureCakeSessionRuntime({
      ...options("/workspace"),
      globalControl: { tools: [], invoke: async () => ({}) },
      agentControl: {
        run: unused,
        start,
        parallel: unused,
        prompt: unused,
        wait: unused,
        abort: unused,
        close: unused,
        lookUp: async () => ({ status: "started", handleId: "lookup" }),
      },
      allowedCakeOperations: ["subagents.start"],
    });
    if (!configured.coordinator) throw new Error("Expected coordinator composition");
    const registry = new CakeOperationRegistry(
      configured.coordinator.operations({
        sessionId: "coordinator",
        resolveModel,
        setModel: async () => undefined,
        info: async () => ({}),
        usage: async () => ({}),
        contextStatus: async () => ({}),
        resolveWidgetTemplate: unusedTemplate,
      }),
    );
    await registry.invoke({ command: "subagents.start", input: { task: "Investigate" } }, context);
    expect(resolveModel).toHaveBeenCalledWith(undefined, "subagent");
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          prefer: "exact",
          provider: "anthropic",
          modelId: "claude-sonnet",
          thinkingLevel: "medium",
        },
        fastMode: true,
      }),
      "coordinator",
      expect.any(AbortSignal),
      expect.anything(),
    );
  });

  it("exposes validated permanent guidance tools only through coordinator composition", async () => {
    const get = vi.fn(async () => ({ instructions: "Existing guidance." }));
    const update = vi.fn(async (input: { instructions: string }) => ({
      instructions: input.instructions,
    }));
    const configured = configureCakeSessionRuntime({
      ...options("/workspace"),
      globalControl: { tools: [], invoke: vi.fn() },
      cakeChatInstructions: { get, update },
      allowedCakeOperations: ["settings.cake-chat.get", "settings.cake-chat.update"],
    });
    if (!configured.coordinator) throw new Error("Expected coordinator composition");
    const registry = new CakeOperationRegistry(
      configured.coordinator.operations({
        sessionId: "coordinator",
        resolveModel: () => ({
          provider: "p",
          modelId: "m",
          thinkingLevel: "off",
          fastMode: false,
        }),
        setModel: async () => undefined,
        info: async () => ({}),
        usage: async () => ({}),
        contextStatus: async () => ({}),
        resolveWidgetTemplate: unusedTemplate,
      }),
    );
    expect(registry.definitions().map((operation) => operation.command)).toEqual([
      "settings.cake-chat.get",
      "settings.cake-chat.update",
    ]);
    expect(registry.help()).toContain("settings");
    expect(registry.operationHelp("settings.cake-chat.update")).toContain("expectedInstructions");
    const read = await registry.invoke({ command: "settings.cake-chat.get" }, context);
    expect(read.details).toMatchObject({ result: { instructions: "Existing guidance." } });
    expect(get).toHaveBeenCalledWith(expect.any(AbortSignal));
    const input = {
      expectedInstructions: "Existing guidance.",
      instructions: "Existing guidance.\nNew guidance.",
    };
    const saved = await registry.invoke({ command: "settings.cake-chat.update", input }, context);
    expect(update).toHaveBeenCalledWith(input, expect.any(AbortSignal));
    expect(saved.details).toMatchObject({ result: { instructions: input.instructions } });
    for (const invalid of [
      { instructions: "Missing read." },
      { expectedInstructions: "", instructions: "x".repeat(16_385) },
      { expectedInstructions: 1, instructions: "Wrong type." },
    ])
      await expect(
        registry.invoke({ command: "settings.cake-chat.update", input: invalid }, context),
      ).rejects.toThrow();
    expect(update).toHaveBeenCalledTimes(1);
    update.mockRejectedValueOnce(new Error("Persistence failed"));
    await expect(
      registry.invoke({ command: "settings.cake-chat.update", input }, context),
    ).rejects.toThrow("Persistence failed");
    const cancelled = { ...context, signal: AbortSignal.abort() };
    await expect(
      registry.invoke({ command: "settings.cake-chat.update", input }, cancelled),
    ).rejects.toThrow();
    expect(update).toHaveBeenCalledTimes(2);
    // Passing a capability does not give ordinary Project Sessions coordinator authority.
    const project = new CakeOperationRegistry(
      projectCakeOperations({ cwd: "/workspace", cakeChatInstructions: { get, update } })(bridge()),
    );
    expect(
      project
        .definitions()
        .every((operation) => !operation.command.startsWith("settings.cake-chat.")),
    ).toBe(true);
  });

  it("offers full control without changing the model-facing catalog", async () => {
    const get = vi.fn(async (input: { projectPath: string }) => ({
      ...input,
      instructions: "Existing guidance.",
    }));
    const operations = coordinatorCakeOperations({
      cwd: "/workspace",
      globalControl: { tools: [], invoke: vi.fn() },
      allowedCakeOperations: ["session.info"],
      projectChatInstructions: { get, update: vi.fn() },
    });
    const host: Parameters<CoordinatorCakeOperations>[0] = {
      sessionId: "coordinator",
      resolveModel: () => ({ provider: "p", modelId: "m", thinkingLevel: "off", fastMode: false }),
      setModel: async () => {},
      info: async () => ({}),
      usage: async () => ({}),
      contextStatus: async () => ({}),
      resolveWidgetTemplate: unusedTemplate,
    };
    const model = new CakeOperationRegistry(operations(host));
    const full = new CakeOperationRegistry(operations(host, { fullControl: true }));
    expect(model.definitions().map((operation) => operation.command)).toEqual(["session.info"]);
    expect(full.operationHelp("artifacts.create")).toContain("artifacts.create");
    expect(
      (
        await full.invoke(
          { command: "settings.project-chat.get", input: { projectPath: "/project" } },
          context,
        )
      ).details,
    ).toMatchObject({ result: { instructions: "Existing guidance." } });
    expect(get).toHaveBeenCalledWith({ projectPath: "/project" }, expect.any(AbortSignal));
  });

  it("validates explicit Project Chat targets and reports only successful committed writes", async () => {
    let committed = "Existing.";
    const get = vi.fn(async (input: { projectPath: string }) => ({
      ...input,
      instructions: committed,
    }));
    const update = vi.fn(
      async (input: {
        projectPath: string;
        expectedInstructions: string;
        instructions: string;
      }) => {
        committed = input.instructions;
        return { projectPath: input.projectPath, instructions: committed };
      },
    );
    const registry = new CakeOperationRegistry(
      coordinatorCakeOperations({
        cwd: "/workspace",
        projectChatInstructions: { get, update },
        globalControl: { tools: [], invoke: vi.fn() },
        allowedCakeOperations: ["settings.project-chat.get", "settings.project-chat.update"],
      })({
        sessionId: "coordinator",
        resolveModel: () => ({
          provider: "p",
          modelId: "m",
          thinkingLevel: "off",
          fastMode: false,
        }),
        setModel: async () => undefined,
        info: async () => ({}),
        usage: async () => ({}),
        contextStatus: async () => ({}),
        resolveWidgetTemplate: unusedTemplate,
      }),
    );
    const input = {
      projectPath: "/zombies",
      expectedInstructions: "Existing.",
      instructions: "Merged.",
    };
    const read = await registry.invoke(
      { command: "settings.project-chat.get", input: { projectPath: input.projectPath } },
      context,
    );
    expect(read.details).toMatchObject({
      result: { projectPath: "/zombies", instructions: "Existing." },
    });
    const saved = await registry.invoke(
      { command: "settings.project-chat.update", input },
      context,
    );
    expect(saved.details).toMatchObject({
      result: { projectPath: "/zombies", instructions: "Merged." },
    });
    expect(update).toHaveBeenCalledWith(input, expect.any(AbortSignal));
    const readback = await registry.invoke(
      { command: "settings.project-chat.get", input: { projectPath: "/zombies" } },
      context,
    );
    expect(readback.details).toMatchObject({ result: { instructions: "Merged." } });
    for (const invalid of [
      { expectedInstructions: "", instructions: "No project." },
      { projectPath: "/zombies", instructions: "No read." },
      { projectPath: "/zombies", expectedInstructions: "Merged." },
      { ...input, instructions: "x".repeat(16_385) },
    ])
      await expect(
        registry.invoke({ command: "settings.project-chat.update", input: invalid }, context),
      ).rejects.toThrow();
    update.mockRejectedValueOnce(new Error("Storage failed"));
    await expect(
      registry.invoke({ command: "settings.project-chat.update", input }, context),
    ).rejects.toThrow("Storage failed");
    await expect(
      registry.invoke(
        { command: "settings.project-chat.update", input },
        { ...context, signal: AbortSignal.abort() },
      ),
    ).rejects.toThrow();
    expect(update).toHaveBeenCalledTimes(2);
    const coding = new CakeOperationRegistry(
      projectCakeOperations({ cwd: "/workspace", projectChatInstructions: { get, update } })(
        bridge(),
      ),
    );
    expect(
      coding
        .definitions()
        .filter((operation) => operation.command.startsWith("settings.project-chat."))
        .map((operation) => operation.command),
    ).toEqual(["settings.project-chat.get", "settings.project-chat.update"]);
  });

  it("exposes Cake Chat's native worktree merge by session reference", async () => {
    const merge = vi.fn(async () => ({ command: "worktrees.merge", outcome: "landed" }));
    const mergeAndResolve = vi.fn(async () => ({
      command: "worktrees.merge-and-resolve",
      outcome: "landed-and-resolved",
      landed: true,
      resolved: true,
      operationId: "operation",
      sessionId: "1a2b3c4d",
      workingDirectory: "/worktree",
      nextStep: "Done",
    }));
    const configured = configureCakeSessionRuntime({
      ...options("/workspace"),
      globalControl: { tools: [], invoke: vi.fn() },
      cakeChatWorktrees: { merge, mergeAndResolve },
      allowedCakeOperations: ["worktrees.merge", "worktrees.merge-and-resolve"],
    });
    if (!configured.coordinator) throw new Error("Expected coordinator composition");
    const registry = new CakeOperationRegistry(
      configured.coordinator.operations({
        sessionId: "coordinator",
        resolveModel: () => ({
          provider: "p",
          modelId: "m",
          thinkingLevel: "off",
          fastMode: false,
        }),
        setModel: async () => undefined,
        info: async () => ({}),
        usage: async () => ({}),
        contextStatus: async () => ({}),
        resolveWidgetTemplate: unusedTemplate,
      }),
    );
    expect(registry.definitions().map((operation) => operation.command)).toEqual([
      "worktrees.merge-and-resolve",
      "worktrees.merge",
    ]);
    expect(registry.help()).toMatch(/^worktrees — /m);
    const result = await registry.invoke(
      { command: "worktrees.merge", input: { sessionId: "1a2b3c4d" } },
      context,
    );
    expect(merge).toHaveBeenCalledWith("1a2b3c4d", expect.any(AbortSignal));
    expect(registry.operationOutputSchema("worktrees.merge-and-resolve")).toContain(
      "resolutionError",
    );
    const resolved = await registry.invoke(
      { command: "worktrees.merge-and-resolve", input: { sessionId: "1a2b3c4d" } },
      context,
    );
    expect(mergeAndResolve).toHaveBeenCalledWith("1a2b3c4d", expect.any(AbortSignal));
    expect(resolved.details).toMatchObject({ result: { landed: true, resolved: true } });
    await expect(
      registry.invoke({ command: "worktrees.merge-and-resolve", input: {} }, context),
    ).rejects.toThrow();
    expect(result.details).toMatchObject({ result: { outcome: "landed" } });
    await expect(
      registry.invoke({ command: "worktrees.merge", input: {} }, context),
    ).rejects.toThrow();
  });

  it("exposes Cake Chat's Project registry as a discoverable projects topic", async () => {
    const project = {
      path: "/Users/me/world/trees/agents",
      name: "agents",
      addedAt: "2026-01-01T00:00:00.000Z",
      lastOpenedAt: "2026-01-01T00:00:00.000Z",
    };
    const control = {
      list: vi.fn(async () => ({
        projects: [
          {
            path: project.path,
            name: project.name,
            projectChatId: "project-chat:" + "a".repeat(64),
          },
        ],
        total: 1,
        offset: 0,
        nextOffset: null,
      })),
      info: vi.fn(async () => ({ project })),
      add: vi.fn(async () => ({ project, alreadyRegistered: false })),
      rename: vi.fn(async () => ({ project: { ...project, name: "Agents" } })),
      remove: vi.fn(async () => ({ ok: true, path: project.path, deleteSessions: false })),
      getSettings: vi.fn(async () => ({ ok: true, projectPath: project.path, settings: {} })),
      updateSettings: vi.fn(async () => ({ ok: true, projectPath: project.path, settings: {} })),
    };
    const commands = [
      "projects.list",
      "projects.info",
      "projects.add",
      "projects.rename",
      "projects.remove",
      "projects.settings.get",
      "projects.settings.update",
    ];
    const configured = configureCakeSessionRuntime({
      ...options("/workspace"),
      globalControl: { tools: [], invoke: vi.fn() },
      cakeChatProjects: control,
      allowedCakeOperations: commands,
    });
    if (!configured.coordinator) throw new Error("Expected coordinator composition");
    const registry = new CakeOperationRegistry(
      configured.coordinator.operations({
        sessionId: "coordinator",
        resolveModel: () => ({
          provider: "p",
          modelId: "m",
          thinkingLevel: "off",
          fastMode: false,
        }),
        setModel: async () => undefined,
        info: async () => ({}),
        usage: async () => ({}),
        contextStatus: async () => ({}),
        resolveWidgetTemplate: unusedTemplate,
      }),
    );
    expect(registry.definitions().map((operation) => operation.command)).toEqual(commands);
    expect(registry.help()).toMatch(/^projects — /m);

    const added = await registry.invoke(
      { command: "projects.add", input: { path: project.path, name: " Agents " } },
      context,
    );
    expect(control.add).toHaveBeenCalledWith(
      { path: project.path, name: "Agents" },
      expect.any(AbortSignal),
    );
    expect(added.details).toMatchObject({ result: { project, alreadyRegistered: false } });
    await registry.invoke({ command: "projects.remove", input: { path: project.path } }, context);
    expect(control.remove).toHaveBeenCalledWith(
      { path: project.path, deleteSessions: false },
      expect.any(AbortSignal),
    );
    await registry.invoke({ command: "projects.list" }, context);
    expect(control.list).toHaveBeenCalledWith({}, expect.any(AbortSignal));
    await registry.invoke({ command: "projects.info", input: { path: project.path } }, context);
    expect(control.info).toHaveBeenCalledWith({ path: project.path }, expect.any(AbortSignal));
    await expect(
      registry.invoke({ command: "projects.add", input: { name: "No path" } }, context),
    ).rejects.toThrow();
    await expect(
      registry.invoke(
        { command: "projects.rename", input: { path: project.path, name: " " } },
        context,
      ),
    ).rejects.toThrow();
    expect(control.rename).not.toHaveBeenCalled();

    await registry.invoke(
      { command: "projects.settings.get", input: { projectPath: project.path } },
      context,
    );
    expect(control.getSettings).toHaveBeenCalledWith(
      { projectPath: project.path },
      expect.any(AbortSignal),
    );
    const changes = {
      worktreeCreateCommand: "tree create {branchName}",
      worktreeRemoveCommand: "tree remove",
      worktreeCommandTimeoutSeconds: 600,
      worktreeLanding: "pull-request",
    };
    await registry.invoke(
      { command: "projects.settings.update", input: { projectPath: project.path, changes } },
      context,
    );
    expect(control.updateSettings).toHaveBeenCalledWith(
      { projectPath: project.path, changes },
      expect.any(AbortSignal),
    );
    await expect(
      registry.invoke(
        {
          command: "projects.settings.update",
          input: { projectPath: project.path, changes: { worktreeLandingMode: "merge" } },
        },
        context,
      ),
    ).rejects.toThrow();
    expect(control.updateSettings).toHaveBeenCalledTimes(1);

    // Icons arrive only as a local file path; Cake reads the image itself.
    const updateHelp = registry.operationHelp("projects.settings.update");
    expect(updateHelp).toContain("iconPath");
    expect(updateHelp).not.toContain("base64");
    await registry.invoke(
      {
        command: "projects.settings.update",
        input: { projectPath: project.path, changes: { iconPath: "~/icon.png" } },
      },
      context,
    );
    expect(control.updateSettings).toHaveBeenLastCalledWith(
      { projectPath: project.path, changes: { iconPath: "~/icon.png" } },
      expect.any(AbortSignal),
    );
    await expect(
      registry.invoke(
        {
          command: "projects.settings.update",
          input: {
            projectPath: project.path,
            changes: { icon: { mimeType: "image/png", data: "iVBORw0KGgo=" } },
          },
        },
        context,
      ),
    ).rejects.toThrow();
    expect(control.updateSettings).toHaveBeenCalledTimes(2);

    // Ordinary Project Sessions never receive Cake Chat's Project registry authority.
    const projectSession = new CakeOperationRegistry(
      projectCakeOperations({ cwd: "/workspace", cakeChatProjects: control })(bridge()),
    );
    expect(projectSession.definitions().every((operation) => operation.topic !== "projects")).toBe(
      true,
    );
  });

  it("rejects coordinator composition without its authority", () => {
    expect(() => coordinatorCakeOperations({ cwd: "/workspace" })).toThrow(
      "coordinator control is unavailable",
    );
  });

  it("offers questions only in a chat that may wait, and shows them before asking", async () => {
    const events: string[] = [];
    const operations = (allowBlockingUserInput: boolean) =>
      coordinatorCakeOperations({
        cwd: "/workspace",
        globalControl: { tools: [], invoke: vi.fn() },
        allowedCakeOperations: ["session.info"],
        allowBlockingUserInput,
        requestInterview: async (record: InterviewRecord) => {
          expect(record.sessionId).toBe("sidecar");
          events.push("request");
          return {};
        },
      })({
        host: { appendEntry: () => void events.push("append") },
        publishSnapshot: async () => void events.push("publish"),
        sessionId: "sidecar",
        resolveModel: () => ({
          provider: "p",
          modelId: "m",
          thinkingLevel: "off",
          fastMode: false,
        }),
        setModel: async () => undefined,
        info: async () => ({}),
        usage: async () => ({}),
        contextStatus: async () => ({}),
        resolveWidgetTemplate: unusedTemplate,
      });
    expect(operations(false).map(({ command }) => command)).toEqual(["session.info"]);
    const definitions = operations(true);
    expect(definitions.map(({ command }) => command)).toEqual(["session.info", "interview.open"]);
    await new CakeOperationRegistry(definitions).invoke(
      {
        command: "interview.open",
        input: {
          request: {
            protocol: "cake.request/v1",
            id: "choice",
            title: "Choose",
            responseSchema: { type: "object" },
            view: { type: "form", fields: [{ id: "answer", label: "Answer", type: "text" }] },
            fallback: { markdown: "Choose" },
          },
        },
      },
      { ...context, runtime: { sessionId: "sidecar", assistantEntryId: "assistant" } },
    );
    expect(events).toEqual(["append", "publish", "request"]);
  });

  it("publishes appended interview metadata before requesting its answer", async () => {
    const events: string[] = [];
    const callbacks = bridge();
    callbacks.host.appendEntry = () => {
      events.push("append");
    };
    callbacks.publishSnapshot = async () => {
      events.push("publish");
    };
    const registry = new CakeOperationRegistry(
      projectCakeOperations({
        cwd: "/workspace",
        requestInterview: async () => {
          events.push("request");
          return {};
        },
      })(callbacks),
    );
    await registry.invoke(
      {
        command: "interview.open",
        input: {
          request: {
            protocol: "cake.request/v1",
            id: "fixture",
            title: "Fixture",
            responseSchema: { type: "object" },
            view: { type: "form", fields: [{ id: "answer", label: "Answer", type: "text" }] },
            fallback: { markdown: "Fixture" },
          },
        },
      },
      context,
    );
    expect(events).toEqual(["append", "publish", "request"]);
  });

  it("dispatches captured feature controls through the real Pi adapter", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cake-operation-composition-"));
    directories.push(directory);
    vi.stubEnv("PI_CODING_AGENT_DIR", join(directory, "agent"));
    const enter = vi.fn(async () => undefined);
    const configured = configureCakeSessionRuntime({
      ...options(directory),
      browserControl: {
        enter,
        cdp: async () => ({ status: "completed", value: null }),
        events: async () => ({ status: "completed", value: [] }),
      },
      allowedCakeOperations: ["browser.enter"],
    });
    const runtime = await createCakeSessionRuntime(configured);
    runtimes.push(runtime);
    await runtime.callCakeOperation?.("browser.enter", {}, context.signal);
    expect(enter).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(await runtime.callCakeOperation?.("browser", {}, context.signal)).toContain(
      "browser.enter",
    );
  });

  it("dispatches an injected feature without built-in feature assembly", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cake-operation-factory-"));
    directories.push(directory);
    vi.stubEnv("PI_CODING_AGENT_DIR", join(directory, "agent"));
    const execute = vi.fn(async (input: { value: string }) => ({ echoed: input.value }));
    const operations = vi.fn<ProjectCakeOperations>(() => [
      {
        command: "app.injected",
        topic: "app",
        summary: "Injected feature",
        inputSchema: Schema.Struct({ value: Schema.String }),
        examples: [{ input: { value: "hello" } }],
        result: "Echoed input",
        execute: (input) =>
          execute(Schema.decodeUnknownSync(Schema.Struct({ value: Schema.String }))(input)),
      },
    ]);
    const runtime = await createCakeSessionRuntime({ ...options(directory), operations });
    runtimes.push(runtime);
    expect(operations).toHaveBeenCalledWith(
      expect.objectContaining({ api: expect.any(Function), sessionId: expect.any(Function) }),
    );
    expect(
      await runtime.callCakeOperation?.("app.injected", { value: "hello" }, context.signal),
    ).toEqual({ echoed: "hello" });
    expect(execute).toHaveBeenCalledWith({ value: "hello" });
  });
});
