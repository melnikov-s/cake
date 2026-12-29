import { Predicate } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentIdKind,
  isShortLink,
  schemaWithShortIds,
  shortenIds,
  shortenLink,
  shortIdsIn,
  withFullIds,
  type AgentIdKind,
} from "../../../src/contracts/agent/agent-ids";
import type {
  CakeOperationOptions,
  CurrentSessionControl,
} from "../../../src/contracts/agent/cake-operation-options";
import { cakeChatControlTools } from "../../../src/contracts/application/window-control-definitions";
import {
  toDraft07JsonSchema,
  type JsonObject,
  type JsonValue,
} from "../../../src/contracts/serialization/json-contract";
import {
  coordinatorCakeOperations,
  projectCakeOperations,
} from "../../../src/layers/AgentOperations";

const session = "01957936-0000-7000-8000-0001f80c961e";
const todo = "5c9e3267-19ed-4e44-8a9b-3c44dd8f790c";
const handle = "d0d63cc4-983c-420c-bf4e-862c8f056e49";
const attachment = "7f1f0a52-6a3e-4f0c-9a55-0c2f4b1d9e10";
const chat = `project-chat:${"a".repeat(56)}15743f2b`;

describe("results that agents read", () => {
  it("shortens sessions, Project Chats, to-dos and subagents and their links", () => {
    expect(
      shortenIds("todos.read", {
        id: todo,
        deepLink: `cake://todo/${todo}`,
        projectChatId: chat,
        associations: [
          { kind: "session", sessionId: session },
          { kind: "subagent", handleId: handle, parentSessionId: chat },
          { kind: "message", ref: `cake://session/${session}?message=entry-42` },
        ],
      }),
    ).toEqual({
      id: "dd8f790c",
      deepLink: "cake://todo/dd8f790c",
      projectChatId: "15743f2b",
      associations: [
        { kind: "session", sessionId: "f80c961e" },
        { kind: "subagent", handleId: "8f056e49", parentSessionId: "15743f2b" },
        { kind: "message", ref: "cake://session/f80c961e?message=entry-42" },
      ],
    });
  });

  it("leaves other IDs, text, native IDs and IDs in another format alone", () => {
    const value = {
      text: `See ${session}`,
      title: session,
      messageId: session,
      threadId: session,
      artifactId: session,
      nativeSessionId: session,
      sessionId: "antigravity-9f2",
      reports: [{ id: session, reference: "attachment" }],
      transcriptFile: `/sessions/${session}.jsonl`,
      url: "https://example.com/",
    };
    expect(shortenIds("sessions.info", value)).toEqual(value);
  });

  it("does not touch the data of a widget or a web page", () => {
    const value = { result: { sessionId: session, id: todo } };
    for (const command of ["artifacts.call", "browser.cdp", "interview.open"])
      expect(shortenIds(command, value)).toEqual(value);
  });

  it("shortens the ID columns of a memory query", () => {
    expect(
      shortenIds("memory.query", {
        columns: ["id", "ref", "text"],
        rows: [
          [todo, `cake://session/${session}`, todo],
          ["m812", null, "note"],
        ],
      }),
    ).toEqual({
      columns: ["id", "ref", "text"],
      rows: [
        ["dd8f790c", "cake://session/f80c961e", todo],
        ["m812", null, "note"],
      ],
    });
  });
});

describe("links", () => {
  it.each([
    [`cake://session/${session}`, "cake://session/f80c961e"],
    [`cake://session/${session}?message=e1`, "cake://session/f80c961e?message=e1"],
    [
      `cake://session/${session}?attachment=${attachment}`,
      `cake://session/f80c961e?attachment=${attachment}`,
    ],
    [
      `cake://subagent/${encodeURIComponent(chat)}/${handle}?message=e1`,
      "cake://subagent/15743f2b/8f056e49?message=e1",
    ],
    [`cake://todo/${todo}`, "cake://todo/dd8f790c"],
  ])("shortens %s and knows which form needs a lookup", (full, short) => {
    expect(shortenLink(full)).toBe(short);
    expect(isShortLink(short)).toBe(true);
    expect(isShortLink(full)).toBe(false);
  });

  it.each([
    `cake://artifact/${session}@r2`,
    "https://example.com/f80c961e",
    "cake://session/draft",
  ])("leaves %s alone", (href) => {
    expect(shortenLink(href)).toBe(href);
    expect(isShortLink(href)).toBe(false);
  });
});

it("drops the length and format of full IDs from the schema that help shows", () => {
  const id = { type: "string", format: "uuid", pattern: "^x$", description: "To-do" };
  const schema = { type: "object", properties: { id, requestId: id } };
  expect(schemaWithShortIds("todos.read", schema)).toEqual({
    schema: {
      type: "object",
      properties: { id: { type: "string", description: "To-do" }, requestId: id },
    },
    accepts: true,
  });
  expect(schemaWithShortIds("settings.labels.update", schema)).toEqual({ schema, accepts: false });
});

/** A control of which only the presence matters: no command runs here. */
const present = (): never =>
  new Proxy(() => undefined, {
    get: (_target, key) =>
      key === Symbol.toPrimitive ? () => "" : key === "then" ? undefined : present(),
    apply: () => present(),
  }) as never;

/**
 * Decide who gets which commands. The test wants all of them. `projectReads` offers a subagent
 * commands that `projectTodos` and `sessionMemory` already bring in here.
 */
type Limits =
  | "projectReads"
  | "allowedCakeOperations"
  | "tools"
  | "auxiliary"
  | "chatSource"
  | "sessionControl"
  | "automationControl";

function everyCommand() {
  // Required, so that a new control cannot hide its commands from this test.
  const options: Required<Omit<CakeOperationOptions, Limits | "currentSessionControl">> & {
    readonly currentSessionControl: Required<CurrentSessionControl>;
  } = {
    cwd: "/workspace",
    allowBlockingUserInput: true,
    globalControl: { tools: cakeChatControlTools(), invoke: present() },
    messageBoardControl: present(),
    requestInterview: present(),
    modelPresets: present(),
    integrationModels: present(),
    planUsage: present(),
    tokenUsage: present(),
    nonChatModelPreferences: present(),
    vscodeControl: present(),
    browserControl: present(),
    worktreeLandingControl: present(),
    mergeQueueControl: present(),
    cakeChatInstructions: present(),
    projectChatInstructions: present(),
    projectTodos: present(),
    recommendProjectTodo: present(),
    chatMemory: present(),
    ephemeralInstructions: present(),
    sessionMemory: present(),
    snapshotPromptFiles: present(),
    cakeChatWorktrees: present(),
    cakeChatProjects: present(),
    agentControl: present(),
    attachmentReferenceControl: present(),
    messageReferenceControl: present(),
    sessionReadControl: present(),
    handoffSession: present(),
    readArtifactState: present(),
    replaceArtifactState: present(),
    updateArtifactState: present(),
    persistArtifact: present(),
    generateInlineWidget: present(),
    reviseInlineWidget: present(),
    renderAuthoredWidget: present(),
    buildChosenModelWidget: present(),
    buildChosenModelHtml: present(),
    chosenModel: present(),
    requireImageResults: present(),
    resolveWidgetTemplate: present(),
    captureWidgetInstance: present(),
    resolveArtifact: present(),
    resolveArtifactForPresentation: present(),
    hasLinkedArtifacts: present(),
    listArtifactMetadata: present(),
    historyArtifact: present(),
    restoreArtifact: present(),
    linkArtifact: present(),
    unlinkArtifact: present(),
    importArtifactFile: present(),
    widgetsFromBriefOnly: false,
    currentSessionControl: {
      resolved: present(),
      canResolve: present(),
      setResolved: present(),
      readPolicy: present(),
      resolveDeferredStandalone: present(),
      snapshotPromptFiles: present(),
      createSession: present(),
      createChildSession: present(),
      forkSession: present(),
      routeFamilyMessage: present(),
      mergeSession: present(),
      rebaseSession: present(),
      discardSession: present(),
      invokeAppControl: present(),
      pendingMessages: present(),
      reorderPendingMessage: present(),
    },
  };
  const { globalControl: _coordinatorOnly, ...projectOptions } = options;
  const access = { fullControl: true } as const;
  return [
    ...coordinatorCakeOperations(options)(present(), access),
    ...projectCakeOperations(projectOptions)(present()),
  ];
}

interface InputField {
  readonly command: string;
  readonly key: string;
  readonly path: readonly string[];
  readonly description: string;
}

/** Every text field that an agent can fill in, at any depth. `[]` in a path is a list. */
function textFields(command: string, schema: JsonObject): InputField[] {
  const visit = (value: unknown, path: readonly string[]): InputField[] => {
    if (Array.isArray(value)) return value.flatMap((item) => visit(item, path));
    if (!Predicate.isObject(value)) return [];
    const key = path.findLast((part) => part !== "[]") ?? "";
    const own =
      value.type === "string" && !value.enum && key
        ? [{ command, key, path, description: String(value.description ?? "") }]
        : [];
    return [
      ...own,
      ...["anyOf", "oneOf", "allOf"].flatMap((name) => visit(value[name], path)),
      ...visit(value.items, [...path, "[]"]),
      ...Object.entries(Predicate.isObject(value.properties) ? value.properties : {}).flatMap(
        ([name, item]) => visit(item, [...path, name]),
      ),
    ];
  };
  return visit(schema, []);
}

const inputAt = ([part, ...rest]: readonly string[], value: string): JsonValue =>
  part === undefined
    ? value
    : part === "[]"
      ? [inputAt(rest, value)]
      : { [part]: inputAt(rest, value) };

/** IDs and references that are not those of a session, to-do or subagent. */
const otherIds: Readonly<Record<string, string>> = {
  artifactId: "artifact",
  attentionRequestId: "to-do attention request",
  automationId: "automation",
  clientId: "OAuth client",
  deviceId: "microphone",
  entryId: "Pi entry",
  exactRef: "artifact",
  itemId: "queued message",
  labelId: "session label",
  labelIds: "session labels",
  leafId: "Pi entry",
  lineageId: "artifact",
  messageId: "Pi entry",
  modelId: "model",
  moduleId: "widget module",
  occurrenceId: "automation occurrence",
  optionId: "choice in a widget",
  partId: "queued message",
  reference: "attachment",
  replyToMessageId: "message between sessions",
  requestId: "retry key",
  runId: "automation run",
  selectedOptionId: "choice in a widget",
  sourceId: "automation note",
  threadId: "message thread",
  topicId: "memory topic",
  turnIds: "memory messages",
  voiceIds: "voices",
  "worktrees.startMergeBatch.repair.target": "full Git commit ID",
};
/** Fields called only `id`. */
const otherPlainIds: Readonly<Record<string, string>> = {
  "artifacts.create": "artifact",
  "diagnostics.search": "diagnostic record",
  "ephemeral-instructions.remove": "skill or temporary instruction",
  "ephemeral-instructions.set-until-compaction": "skill or temporary instruction",
  "html.present": "artifact",
  "interview.open": "question card and its fields",
  "sessions.cancel-scheduled": "scheduled message",
  "sessions.deliveries.retry": "delivery",
  "sessions.reports.acknowledge": "report",
  "sessions.reports.read": "report",
  "sessions.scheduled-info": "scheduled message",
  "settings.dictation.vocabulary.change": "word",
  "settings.integrations.remove": "integration",
  "settings.integrations.set-enabled": "integration",
  "settings.integrations.set-icon": "integration",
  "settings.integrations.update": "integration",
  "settings.labels.update": "session label",
  "settings.presets.prompt": "model preset",
  "settings.presets.remove": "model preset",
  "settings.presets.reorder": "model presets",
  "settings.presets.update": "model preset",
  "settings.resources.incident": "resource incident",
  "vscode.selections.remove": "selection",
  "widgets.attach": "widget",
  "widgets.detach": "widget",
  "widgets.instantiate": "artifact",
  "widgets.present": "artifact",
};
/** A saved automation keeps its attachments, and a model choice can carry a whole preset. */
const nestedPlainId = /(^|\.)(preset|attachments\.\[\]|annotations\.\[\]|inputReference)\.id$/;
const looksLikeId =
  /(^|[a-z])(id|ids|ref|refs|reference|references|link|links|handle|handles)$|(Id|Ids|Ref|Refs|Reference|References|Link|Links|Handle|Handles)$|^(session|sessions|todo|todos|subagent|worker|parent|child|children|target|targets|recipient|recipients|audience|sender|requester)$/;
const mentionsId = /\b(session|chat|to-?do|subagent|handle|worker)s?'? (ID|reference|link)s?\b/i;

describe("commands that take an ID", () => {
  const fields = everyCommand().flatMap((definition) =>
    textFields(
      definition.command,
      definition.inputJsonSchema ?? toDraft07JsonSchema(definition.inputSchema),
    ),
  );
  const forms: Record<AgentIdKind, readonly (readonly [full: string, short: string])[]> = {
    session: [
      [session, "f80c961e"],
      [chat, "15743f2b"],
    ],
    todo: [[todo, "dd8f790c"]],
    subject: [[todo, "dd8f790c"]],
    subagent: [[handle, "8f056e49"]],
    link: [
      [`cake://session/${session}?message=e1`, "cake://session/f80c961e?message=e1"],
      [`cake://subagent/${session}/${handle}`, "cake://subagent/f80c961e/8f056e49"],
      [`cake://todo/${todo}`, "cake://todo/dd8f790c"],
    ],
  };

  it("sees every command", () => {
    expect(new Set(fields.map((field) => field.command)).size).toBeGreaterThan(150);
  });

  it("names what each ID in their input belongs to", () => {
    const unknown = fields.filter(
      ({ command, key, path, description }) =>
        (looksLikeId.test(key) || mentionsId.test(description)) &&
        !agentIdKind(command, key) &&
        !(key in otherIds) &&
        !(`${command}.${path.join(".")}` in otherIds) &&
        !(/^ids?$/.test(key) && command in otherPlainIds) &&
        !nestedPlainId.test(path.join(".")),
    );
    // A new field for a session, to-do or subagent belongs in `agentIdKind`. Any other ID
    // belongs in `otherIds`.
    expect(unknown.map(({ command, path }) => `${command} ${path.join(".")}`)).toEqual([]);
  });

  it("keeps the full Git target when shortening a merge repair's session IDs", () => {
    const target = "a".repeat(40);
    const input = { repair: { target }, sessions: [{ sessionId: session }] };
    expect(shortenIds("worktrees.startMergeBatch", input)).toEqual({
      repair: { target },
      sessions: [{ sessionId: "f80c961e" }],
    });
  });

  it("accept the short form and the full form", () => {
    const accepted = fields.filter(({ command, key }) => agentIdKind(command, key));
    expect(accepted.length).toBeGreaterThan(100);
    for (const { command, key, path } of accepted) {
      const kind = agentIdKind(command, key)!;
      for (const [full, short] of forms[kind]) {
        const input = inputAt(path, short) as JsonObject;
        const uses = shortIdsIn(command, input);
        expect(uses, `${command} ${path.join(".")}`).toEqual([{ kind, value: short }]);
        const expanded = inputAt(path, full) as JsonObject;
        expect(withFullIds(command, input, [{ kind, value: short, full }])).toEqual(expanded);
        expect(shortIdsIn(command, expanded)).toEqual([]);
        // What a result shows is what a command takes.
        expect(shortenIds(command, expanded)).toEqual(input);
      }
    }
  });
});
