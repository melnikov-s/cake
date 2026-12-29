import { toDraft07JsonSchema } from "../../../src/contracts/serialization/json-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Schema } from "effect";
import { AgentSessionListInput } from "../../../src/contracts/project-sessions/agent-session-list";
import { BackendAgentInvocation } from "../../../src/contracts/application/backend-agent-control";
import { backendAgentTools } from "../../../src/contracts/application/backend-agent-tools";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { projectCakeOperations } from "../../../src/layers/AgentOperations";
import * as projectSessionOperations from "../../../src/domain/project-sessions/cake-session-operations";
import { createConversationOperations } from "../../../src/domain/conversations/cake-conversation-operations";
import type { CakeOperationOptions } from "../../../src/contracts/agent/cake-operation-options";
import type { ProjectCakeOperations } from "../../../src/contracts/agent/cake-operation-api";
import { unusedTemplate } from "../helpers/unusedTemplate";

type CurrentSessionControl = NonNullable<CakeOperationOptions["currentSessionControl"]>;

const bridge: Parameters<ProjectCakeOperations>[0] = {
  host: { appendEntry: () => undefined },
  api: () => {
    throw new Error("Operation registration must not access the lazy runtime API");
  },
  sessionId: () => "session-1",
  publishSnapshot: async () => undefined,
  getAvailableOfType: async () => [],
  resolveWidgetTemplate: unusedTemplate,
};

function control(overrides: Partial<CurrentSessionControl> = {}): CurrentSessionControl {
  return {
    resolved: () => false,
    setResolved: async () => undefined,
    readPolicy: async () => ({ canFork: true, deferResolution: true }),
    resolveDeferredStandalone: async () => undefined,
    ...overrides,
  };
}

function operations(overrides: Partial<CakeOperationOptions> = {}) {
  return projectCakeOperations({ cwd: "/project", ...overrides })(bridge);
}

function commands(overrides: Partial<CakeOperationOptions> = {}) {
  return operations(overrides).map((operation) => operation.command);
}

afterEach(() => vi.restoreAllMocks());

describe("Project Session operation capabilities", () => {
  it("grants explicit Project Chat tools only with a capability and never to a read-only auxiliary", () => {
    const projectChatInstructions = {
      get: async (input: { projectPath: string }) => ({ ...input, instructions: "" }),
      update: async (input: { projectPath: string; instructions: string }) => ({
        projectPath: input.projectPath,
        instructions: input.instructions,
      }),
    };
    const names = ["settings.project-chat.get", "settings.project-chat.update"];
    expect(commands({ projectChatInstructions })).toEqual(expect.arrayContaining(names));
    for (const unavailable of [
      commands(),
      commands({ projectChatInstructions, auxiliary: true, tools: ["read"] }),
      commands({ projectChatInstructions, allowedCakeOperations: ["session.info"] }),
    ])
      for (const name of names) expect(unavailable).not.toContain(name);
  });

  it("keeps local operations available without a current-session control", () => {
    const definitions = operations();
    expect(definitions.map((operation) => operation.command)).toEqual(
      expect.arrayContaining(["session.info", "session.rename", "session.usage", "context.status"]),
    );
    expect(definitions.every((operation) => operation.requires === undefined)).toBe(true);
  });

  it.each([
    {
      capability: "createSession",
      overrides: { createSession: async () => null },
      enabled: ["session.create"],
    },
    {
      capability: "forkSession",
      overrides: { forkSession: async () => null },
      enabled: ["session.fork"],
    },
    {
      capability: "createChildSession",
      overrides: { createChildSession: async () => null },
      enabled: ["sessions.create-child"],
    },
    {
      capability: "mergeSession",
      overrides: { mergeSession: async () => null },
      enabled: ["worktrees.merge"],
    },
    {
      capability: "rebaseSession",
      overrides: { rebaseSession: async () => null },
      enabled: ["worktrees.rebase"],
    },
    {
      capability: "discardSession",
      overrides: { discardSession: async () => null },
      enabled: ["worktrees.discard"],
    },
    {
      capability: "pendingMessages",
      overrides: { pendingMessages: async () => ({ items: [] }) },
      enabled: ["sessions.pending", "sessions.pending-info"],
    },
    {
      capability: "reorderPendingMessage",
      overrides: { reorderPendingMessage: async () => ({ items: [] }) },
      enabled: ["sessions.reorder"],
    },
  ] satisfies Array<{
    capability: keyof CurrentSessionControl;
    overrides: Partial<CurrentSessionControl>;
    enabled: string[];
  }>)(
    "uses the declared $capability without requiring an app gateway",
    ({ capability, overrides, enabled }) => {
      const baseline = commands({ currentSessionControl: control() });
      for (const command of enabled) expect(baseline).not.toContain(command);
      const definitions = operations({ currentSessionControl: control(overrides) });
      expect(
        definitions
          .filter((operation) => operation.requires === capability)
          .map((operation) => operation.command),
      ).toEqual(enabled);
      expect(definitions.map((operation) => operation.command)).not.toContain("app.state");
    },
  );

  it("gates app-backed operations, including generated definitions, on invokeAppControl", () => {
    const definitions = operations({
      currentSessionControl: control({ invokeAppControl: async () => null }),
    });
    const appBacked = [
      "app.state",
      "app.home",
      "app.workspace",
      "app.user-selection",
      "settings.window.get",
      "settings.window.update",
      "settings.list",
      "settings.get",
      "settings.update",
      "project.settings.get",
      "session-labels.list",
      "notifications.send",
      "sessions.list",
      "sessions.compact",
      "sessions.compact-batch",
      "sessions.tool-prune",
      "sessions.open",
      "sessions.review",
      "sessions.attach",
      "sessions.context",
      "sessions.cancel-queued",
      "sessions.send-batch",
      "sessions.schedule",
    ];
    const withoutGateway = commands({ currentSessionControl: control() });
    for (const command of appBacked) {
      expect(definitions.find((operation) => operation.command === command)?.requires).toBe(
        "invokeAppControl",
      );
      expect(withoutGateway).not.toContain(command);
    }
  });

  it("forwards sessions.attach to the app with its validated input and help", async () => {
    const invokeAppControl = vi.fn(async () => ({ ok: true }));
    const registry = new CakeOperationRegistry(
      // SAFETY: the operation reaches only invokeAppControl on the runtime API.
      createConversationOperations(() => ({ invokeAppControl }) as never),
    );
    expect(registry.topicHelp("sessions")).toContain("sessions.attach");
    expect(registry.operationHelp("sessions.attach")).toContain("history.inspect");
    const context = { signal: new AbortController().signal, toolCallId: "call-1", runtime: {} };
    const input = { workspacePath: "/project", integration: "example", nativeRef: "thread_1" };
    await registry.invoke({ command: "sessions.attach", input }, context);
    expect(invokeAppControl).toHaveBeenCalledExactlyOnceWith(
      "sessions.attach",
      input,
      expect.any(AbortSignal),
    );
    await expect(
      registry.invoke({ command: "sessions.attach", input: { ...input, nativeRef: " " } }, context),
    ).rejects.toThrow();
    expect(invokeAppControl).toHaveBeenCalledOnce();
  });

  it("advertises and decodes tool prune without public tool-compact aliases", () => {
    const registry = new CakeOperationRegistry(
      operations({ currentSessionControl: control({ invokeAppControl: async () => null }) }),
    );
    const help = registry.operationHelp("sessions.tool-prune");
    expect(registry.topicHelp("sessions")).toContain("sessions.tool-prune");
    expect(help).not.toMatch(/tool[ -]?compact/i);
    expect(
      commands({ currentSessionControl: control({ invokeAppControl: async () => null }) }),
    ).not.toContain("sessions.tool-compact");
    const decode = Schema.decodeUnknownSync(BackendAgentInvocation);
    expect(decode({ name: "sessions.tool-prune", arguments: { sessionId: "target" } })).toEqual({
      name: "sessions.tool-prune",
      arguments: { sessionId: "target" },
    });
    expect(() =>
      decode({ name: "sessions.tool-compact", arguments: { sessionId: "target" } }),
    ).toThrow();
  });

  it("accepts a Project icon only as a local file path", async () => {
    const registry = new CakeOperationRegistry(
      operations({ currentSessionControl: control({ invokeAppControl: async () => null }) }),
    );
    const help = registry.operationHelp("project.settings.update");
    expect(help).toContain("iconPath");
    expect(help).not.toContain("base64");
    const invoke = (changes: object) =>
      registry.invoke(
        { command: "project.settings.update", input: { changes } },
        { signal: new AbortController().signal, toolCallId: "icon", runtime: {} },
      );
    // A valid input passes decoding and reaches the lazy runtime API, which this bridge forbids.
    await expect(invoke({ iconPath: "/tmp/icon.png" })).rejects.toThrow(
      "must not access the lazy runtime API",
    );
    await expect(invoke({ icon: { mimeType: "image/png", data: "iVBORw0KGgo=" } })).rejects.toThrow(
      /icon/,
    );
  });

  it("keeps real Project Session discovery within reviewed character budgets", () => {
    const registry = new CakeOperationRegistry(
      operations({
        currentSessionControl: control({
          invokeAppControl: async () => null,
          createChildSession: async () => null,
        }),
      }),
    );
    // Character budgets avoid adding a tokenizer dependency; provider token counts differ.
    expect(registry.help().length).toBeLessThan(2_000);
    for (const topic of registry.availableTopics()) {
      expect(registry.topicHelp(topic)?.length, topic).toBeLessThan(8_000);
    }
    expect(registry.operationHelp("sessions.open")?.length).toBeLessThan(4_000);
  });

  it("advertises the exact session navigation schema and user-owned permission in Cake help", () => {
    const definitions = operations({
      currentSessionControl: control({ invokeAppControl: async () => null }),
    });
    const navigation = definitions.find((operation) => operation.command === "sessions.open");
    expect(navigation).toBeDefined();
    if (!navigation) throw new Error("Expected navigation capability");
    expect(toDraft07JsonSchema(navigation.inputSchema)).toMatchObject({
      type: "object",
      properties: {
        sessionId: { type: "string", minLength: 1, maxLength: 256 },
        messageId: { type: "string", minLength: 1, maxLength: 256 },
      },
      required: ["sessionId"],
      additionalProperties: false,
    });
    const registry = new CakeOperationRegistry(definitions);
    expect(registry.topicHelp("sessions")).toContain("sessions.open —");
  });

  it("accepts scoped non-resolved listings in the shared session-list contract", () => {
    for (const input of [
      {},
      { projectPath: "/project", query: "task", status: "running", limit: 10 },
      { projection: "workflow" },
      { projection: "workflow", projectPath: "/project", status: "done" },
    ]) {
      expect(Schema.decodeUnknownSync(AgentSessionListInput)(input)).toEqual(input);
      expect(
        Schema.decodeUnknownSync(BackendAgentInvocation)({
          name: "sessions.list",
          arguments: input,
        }),
      ).toEqual({ name: "sessions.list", arguments: input });
    }
  });

  it.each([
    { includeResolved: true },
    { includeResolved: false },
    { status: "resolved" },
    { projection: "workflow", includeResolved: true },
    { projection: "workflow", includeResolved: false },
    { projection: "workflow", status: "resolved" },
  ])("rejects historical listing options: %j", (input) => {
    expect(() =>
      Schema.decodeUnknownSync(AgentSessionListInput)(input, { onExcessProperty: "error" }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(BackendAgentInvocation)(
        { name: "sessions.list", arguments: input },
        { onExcessProperty: "error" },
      ),
    ).toThrow();
  });

  it("rejects invalid session-list input before invoking the app gateway", async () => {
    const invokeAppControl = vi.fn(async () => null);
    const registry = new CakeOperationRegistry(
      operations({ currentSessionControl: control({ invokeAppControl }) }),
    );
    await expect(
      registry.invoke(
        { command: "sessions.list", input: { includeResolved: true } },
        { signal: new AbortController().signal, toolCallId: "session-list", runtime: {} },
      ),
    ).rejects.toThrow();
    expect(invokeAppControl).not.toHaveBeenCalled();
  });

  it("advertises only non-resolved project-scoped listings in generated schemas and help", () => {
    const definitions = operations({
      currentSessionControl: control({ invokeAppControl: async () => null }),
    });
    const listing = definitions.find((operation) => operation.command === "sessions.list");
    const backendListing = backendAgentTools().find((tool) => tool.command === "sessions.list");
    if (!listing || !backendListing) throw new Error("Expected session-list definitions");
    const parameters = toDraft07JsonSchema(listing.inputSchema);
    expect(parameters).toEqual(backendListing.parameters);
    expect(parameters).toMatchObject({
      type: "object",
      properties: {
        projection: {
          enum: ["workflow"],
          description: expect.any(String),
        },
      },
      additionalProperties: false,
    });
    expect(JSON.stringify(parameters)).not.toContain("includeResolved");
    expect(JSON.stringify(parameters)).not.toContain('"resolved"');
    expect(listing.examples).toContainEqual({ input: { projection: "workflow" } });
    expect(backendListing.guidance).toEqual(
      expect.arrayContaining([expect.stringContaining("Only non-resolved sessions")]),
    );
    expect(backendListing.examples).toContainEqual({ input: { projection: "workflow" } });
  });

  it.each([undefined, true, false])(
    "honors canResolve=%s for the setResolved capability",
    (canResolve) => {
      const available = commands({
        currentSessionControl: control({
          canResolve: canResolve === undefined ? undefined : () => canResolve,
        }),
      });
      expect(available.includes("session.resolve")).toBe(canResolve !== false);
    },
  );

  it("uses capability metadata rather than command names or prefixes", () => {
    const create = projectSessionOperations.createProjectSessionOperations(bridge.api)[0];
    const info = createConversationOperations(bridge.api).find(
      (operation) => operation.command === "session.info",
    );
    if (!create || !info) throw new Error("Expected real create and info definitions");
    vi.spyOn(projectSessionOperations, "createProjectSessionOperations").mockReturnValue([
      { ...create, command: "app.renamed-create" },
      { ...info, command: "sessions.local-info" },
    ]);
    const unavailable = commands();
    expect(unavailable).not.toContain("app.renamed-create");
    expect(unavailable).toContain("sessions.local-info");
    expect(
      commands({ currentSessionControl: control({ createSession: async () => null }) }),
    ).toContain("app.renamed-create");
  });

  it("still applies explicit grants and read-only auxiliary restrictions", () => {
    const currentSessionControl = control({ invokeAppControl: async () => null });
    expect(commands({ currentSessionControl, allowedCakeOperations: ["app.state"] })).toEqual([
      "app.state",
    ]);
    expect(commands({ allowedCakeOperations: ["app.state"] })).toEqual([]);
    expect(commands({ currentSessionControl, auxiliary: true })).toEqual([
      "session.info",
      "session.usage",
      "context.status",
    ]);
  });
});
