import { Schema } from "effect";
import { describe, expect, it, vi } from "vitest";
import { cakeChatControlTools } from "../../../src/contracts/application/window-control-definitions";
import {
  emptyProjectTodos,
  projectTodoBaseline,
  PROJECT_TODO_AUTO_COMPLETION_RULE,
  PROJECT_TODO_CREATION_RULE,
} from "../../../src/contracts/projects/project-todos";
import { createCakeBrowserOperations } from "../../../src/domain/browser/cake-browser-operations";
import { createGlobalControlOperations } from "../../../src/domain/application/cake-global-control-operations";
import { createAgentControlOperations } from "../../../src/domain/subagents/cake-subagent-operations";
import { createMessageOperations } from "../../../src/domain/conversations/cake-message-operations";
import { createProjectTodoOperations } from "../../../src/domain/projects/project-todo-operations";
import { createWidgetAttachmentOperations } from "../../../src/domain/widgets/cake-widget-attachment-operations";
import { createCakeChatWorktreeOperations } from "../../../src/domain/worktrees/cake-session-worktree-operations";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { coordinatorSystemPrompt } from "../../../src/services/agent/runtime/coordinator-system-prompt";
import { coreChatOperations } from "../../../src/services/agent/runtime/core-chat-operations";
import browserPrompt from "../../../src/services/agent/runtime/prompts/browser.md?raw";
import { chatMemoryInstructions } from "../../../src/contracts/cake-chats/chat-memory-prompt";
import { presetGuidance } from "../../../src/contracts/model-presets/preset-context";

const unused = async (): Promise<never> => {
  throw new Error("Reference generation must not execute controls");
};
const attachWidget = vi.fn(async () => ({ attached: true }));
const configuration = {
  provider: "test",
  modelId: "test",
  thinkingLevel: "off",
  fastMode: false,
} as const;
const operations = new CakeOperationRegistry([
  ...createAgentControlOperations(
    {
      run: unused,
      start: unused,
      parallel: unused,
      prompt: unused,
      wait: unused,
      abort: unused,
      close: unused,
      lookUp: async () => ({ status: "started", handleId: "lookup" }),
    },
    () => "cake-chat",
    () => configuration,
    true,
  ),
  ...createGlobalControlOperations(
    { tools: cakeChatControlTools(), invoke: unused },
    () => configuration,
  ),
  ...createProjectTodoOperations({
    select: unused,
    list: unused,
    read: unused,
    create: unused,
    update: unused,
    updateMany: unused,
  }),
  ...createMessageOperations({ list: unused, read: unused, open: unused }),
  ...createCakeChatWorktreeOperations({ merge: unused, mergeAndResolve: unused }),
  ...createWidgetAttachmentOperations(attachWidget),
]);
const reference = coreChatOperations(operations);
const prompt = coordinatorSystemPrompt("", "/docs", reference);

const line = (command: string) =>
  reference.split("\n").find((item) => item.startsWith(`${command} {`));
const inputSchema = (command: string): { required?: string[]; properties?: object } => {
  const help = operations.operationHelp(command);
  if (!help) throw new Error(`Missing ${command}`);
  return JSON.parse(help.split("Input schema:\n")[1]!.split("\n")[0]!);
};
/** Top-level keys of a `{a, b?:"x"|{c}}` calling sketch. */
const topLevelKeys = (sketch: string) => {
  const keys: { name: string; optional: boolean }[] = [];
  let depth = 0;
  let quoted = false;
  let current = "";
  for (const character of sketch.slice(1, -1) + ",") {
    if (character === '"') quoted = !quoted;
    if (!quoted && "{[".includes(character)) depth += 1;
    if (!quoted && "}]".includes(character)) depth -= 1;
    if (!quoted && depth === 0 && character === ",") {
      const name = current.trim().match(/^[A-Za-z]+/)?.[0] ?? "";
      if (name) keys.push({ name, optional: current.trim()[name.length] === "?" });
      current = "";
    } else current += character;
  }
  return keys;
};

describe("core coordinator calling reference", () => {
  it("projects real launch and scoped lifecycle contracts, not Project Session-local controls", () => {
    expect(line("sessions.create")).toBe(
      'sessions.create {workspacePath, name, initialPrompt, worktreeName?, model?, resultDelivery?:"reply"|"notification"|"ignore", todoId?, newTodo?}',
    );
    expect(inputSchema("sessions.create").properties).toHaveProperty("landingHold");
    // "Use Aquifer" and a pasted reference both work from the prompt alone, without a fallback.
    for (const text of [reference, operations.operationHelp("sessions.create")]) {
      expect(text).toContain("pass a model from models.list {integration}");
      expect(text).toContain("For a <cake-model> reference in a message, pass its JSON unchanged");
      expect(text).toContain("never substitute another model, integration or Pi");
    }
    expect(operations.operationHelp("sessions.set-landing-hold")).toContain(
      "always needs fresh readiness",
    );
    expect(line("sessions.fork")).toBe(
      'sessions.fork {workspacePath, name, initialPrompt, worktreeName, resultDelivery?:"reply"|"notification"|"ignore", todoId?}',
    );
    expect(line("subagents.start")).toBe(
      'subagents.start {task, projectPath?, continuation?:"none"|"resume", todoId?}',
    );
    expect(line("subagents.follow-up")).toBe("subagents.follow-up {handleId, text}");
    expect(line("sessions.send")).toContain('delivery?:"fyi"|"prompt"|"steer"|"queue"');
    expect(line("sessions.send")).toContain("sessionId");
    expect(line("sessions.send")).not.toContain("sessionId?");
    expect(line("worktrees.merge")).toBe("worktrees.merge {sessionId}");
    expect(line("worktrees.merge-and-resolve")).toBe("worktrees.merge-and-resolve {sessionId}");
    expect(line("sessions.resolve")).toBe(
      'sessions.resolve {targets:[{kind:"project", sessionId}], resolved}',
    );
    expect(line("messages.read")).toBe("messages.read {ref, offset?, maxChars?}");
    expect(reference).not.toContain("session.create ");
    expect(reference).not.toContain("session.resolve ");
  });

  it("discovers the exact Semantic Review target and the side effect in Project Chat help", () => {
    expect(operations.topicHelp("sessions")).toContain("sessions.review — Open Semantic Review");
    expect(inputSchema("sessions.review")).toMatchObject({
      properties: {
        sessionId: { type: "string" },
        scope: { enum: ["branch"] },
      },
      required: ["sessionId", "scope"],
    });
    expect(operations.operationHelp("sessions.review")).toContain("tool-free Review Chat");
  });

  it("renders every registered required input, plus caller-required targets, as required", () => {
    // Shared contracts may default a key for some callers; permanent chats must still pass it.
    const callerRequired: Record<string, readonly string[]> = { "sessions.send": ["sessionId"] };
    const sketches = reference.split("\n").filter((item) => /^[a-z-]+(\.[a-z-]+)+ \{/.test(item));
    expect(sketches.length).toBeGreaterThan(10);
    for (const sketch of sketches) {
      const command = sketch.slice(0, sketch.indexOf(" {"));
      const schema = inputSchema(command);
      const keys = topLevelKeys(sketch.slice(command.length + 1));
      for (const key of [...(schema.required ?? []), ...(callerRequired[command] ?? [])])
        expect(keys, `${command} ${key}`).toContainEqual({ name: key, optional: false });
      for (const key of keys) {
        expect(Object.keys(schema.properties ?? {}), `${command} ${key.name}`).toContain(key.name);
        expect(key.optional, `${command} ${key.name}`).toBe(
          !schema.required?.includes(key.name) && !callerRequired[command]?.includes(key.name),
        );
      }
    }
    expect(Object.keys(callerRequired).every((command) => line(command))).toBe(true);
  });

  it("keeps deterministic tool prune separate from model compaction controls", () => {
    expect(line("sessions.tool-prune")).toBe("sessions.tool-prune {sessionId}");
  });

  it("exposes the unified attachment operations without a second plugin recipe", () => {
    expect(line("widgets.attach")).toContain("lineageId");
    expect(line("widgets.attach")).toContain("target");
    expect(line("widgets.attach")).toContain('"tab"');
    expect(line("widgets.detach")).toBe("widgets.detach {id}");
    expect(line("widgets.attachments")).toBe("widgets.attachments {}");
    expect(reference).not.toContain("plugins.present");
    expect(attachWidget).not.toHaveBeenCalled();
  });

  it("exposes complete common to-do editing and generated association shapes", () => {
    expect(line("todos.list")).toContain('state?:"open"|"done"');
    expect(line("todos.list")).toContain("query?");
    expect(line("todos.read")).toBe("todos.read {id?, ids?}");
    expect(reference).toContain("Read several to-dos with one call: ids takes up to 50.");
    expect(line("todos.create")).toContain('{kind:"session", sessionId, title}');
    for (const key of [
      "id",
      "expectedRevision",
      "title?",
      "description?",
      "remainingWork?",
      'state?:"open"|"done"',
      "associations?",
      "needsAttention?",
      "attentionReason?",
      "attentionRequestId?",
    ])
      expect(line("todos.update")).toContain(key);
  });

  it("includes each shared contract once, without specialist schemas", () => {
    const assembled = `${prompt}\n${projectTodoBaseline(emptyProjectTodos())}`;
    expect(assembled.split(PROJECT_TODO_AUTO_COMPLETION_RULE)).toHaveLength(2);
    expect(prompt.match(/sessions\.create \{/g)).toHaveLength(1);
    for (const specialist of [
      "widgets.present {",
      "settings.window.update {",
      "Input schema:",
      "$schema",
    ])
      expect(reference).not.toContain(specialist);
  });

  it.each(["Cake Chat", "Project Chat"] as const)(
    "includes the core operation sketches, recall and to-do creation guidance once for %s",
    (chat) => {
      const docs = `/Users/user/.pi/agent/cake-docs/${"a".repeat(64)}`;
      const assembled = [
        coordinatorSystemPrompt("", docs, reference),
        chatMemoryInstructions(chat),
        projectTodoBaseline(emptyProjectTodos(), chat),
        presetGuidance({
          id: "00000000-0000-4000-8000-000000000001",
          prompt: "Be concise; retain necessary constraints.",
        }),
      ].join("\n\n");
      for (const command of [
        "sessions.create",
        "sessions.fork",
        "subagents.start",
        "todos.create",
        "todos.update",
        "sessions.send",
        "sessions.abort",
        "worktrees.merge",
        "sessions.resolve",
        "messages.read",
        "widgets.attach",
        "widgets.detach",
        "widgets.attachments",
      ])
        expect(
          assembled.split("\n").filter((item) => item.startsWith(`${command} {`)),
        ).toHaveLength(1);
      expect(assembled.match(/^## Find and read past dialogue$/gm)).toHaveLength(1);
      expect(assembled.split(PROJECT_TODO_CREATION_RULE)).toHaveLength(2);
    },
  );

  it("never advertises missing or disabled controls", () => {
    expect(coreChatOperations(new CakeOperationRegistry([]))).toBe("");
    const hidden = operations
      .definitions()
      .map((definition) => ({ ...definition, available: () => false }));
    expect(coreChatOperations(new CakeOperationRegistry(hidden))).toBe("");
  });

  it("explains operating websites only with the browser commands, whose calls it shows correctly", async () => {
    const cdp = vi.fn(async () => ({ status: "completed" as const, value: null }));
    const browser = createCakeBrowserOperations({ enter: async () => undefined, cdp, events: cdp });
    expect(coreChatOperations(new CakeOperationRegistry(browser))).toBe(browserPrompt.trim());
    expect(reference).not.toContain("## Websites");

    const registry = new CakeOperationRegistry(browser);
    const context = { signal: new AbortController().signal, toolCallId: "browser", runtime: {} };
    expect(browserPrompt).toContain("browser.enter {}");
    await registry.invoke({ command: "browser.enter", input: {} }, context);
    expect(browserPrompt).toContain('browser.cdp {method:"Page.navigate", params:{url}}');
    const params = { url: "https://example.com" };
    await registry.invoke(
      { command: "browser.cdp", input: { method: "Page.navigate", params } },
      context,
    );
    expect(cdp).toHaveBeenCalledWith("Page.navigate", params, expect.any(AbortSignal), undefined);
  });

  it("uses changed registered requiredness, literal values and local refs without another handwritten schema", () => {
    const definition = operations.definitions().find((item) => item.command === "sessions.create");
    if (!definition) throw new Error("Missing create operation");
    const changed = new CakeOperationRegistry([
      {
        ...definition,
        inputSchema: Schema.Struct({}),
        inputJsonSchema: {
          type: "object",
          required: ["newRequired", "worktreeName"],
          properties: {
            newRequired: { type: "string" },
            worktreeName: { type: "string" },
            resultDelivery: { $ref: "#/definitions/delivery" },
            advanced: { type: "string" },
          },
          definitions: { delivery: { enum: ["new-value"] } },
        },
      },
    ]);
    expect(coreChatOperations(changed)).toContain(
      'sessions.create {newRequired, worktreeName, resultDelivery?:"new-value"}',
    );
    expect(coreChatOperations(changed)).not.toContain("advanced?");
  });
});
