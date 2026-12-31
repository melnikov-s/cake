import { isAppearanceControl } from "../../contracts/application/cake-settings-schema";
import { Effect, FileSystem, Option, Path, Predicate, Result, Schema, type Scope } from "effect";
import { Base64 } from "effect/encoding";
import { HttpClient, HttpClientRequest } from "effect/http";
import {
  ArtifactCommandError,
  ArtifactHostInvocation,
  artifactHostCommandDescriptions,
  artifactHostCommands,
} from "../../contracts/artifacts/artifact-commands";
import { BackendAgentInvocation } from "../../contracts/application/backend-agent-control";
import { cakeChatControlTools } from "../../contracts/application/window-control-definitions";
import { backendAgentTools } from "../../contracts/application/backend-agent-tools";
import { backendAgentSettingsTools } from "../../contracts/application/agent-settings-tools";
import { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import { globalArtifactOperationContracts } from "../../contracts/artifacts/global-artifact-control";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import {
  toDraft07JsonSchema,
  jsonObjectSchema,
  type JsonObject,
  type JsonValue,
} from "../../contracts/serialization/json-contract";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import { isUnknownCakeCommand } from "../../services/agent/runtime/cake-operation-registry";
import {
  WidgetCakeOperations,
  type WidgetCommand,
} from "../../services/widgets/WidgetCakeOperations";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { rejectArtifactRuntimeReentry } from "../../services/artifact-runtime/ArtifactRuntimeExecution";
import * as agentControl from "../application/agentControl";
import * as artifactShell from "./artifactShell";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import * as chatTargets from "../cake-chats/cakeChatTargets";
import * as metadata from "../project-sessions/projectSessionMetadata";
import * as projectSessions from "../project-sessions/projectSessionOperations";
import * as agentIds from "../project-sessions/agentIds";
import * as sessionReferences from "../project-sessions/sessionReferences";
import * as sessionCompaction from "../project-sessions/sessionCompaction";
import { SessionToolPruneInput } from "../../contracts/project-sessions/session-compaction";
import * as sessionChats from "../conversations/sessionChats";
import { toJsonValue } from "../../utils/to-json-value";
import {
  assertWidgetCommand,
  isWidgetCommand,
  widgetAttachmentContracts,
} from "../../contracts/widgets/widget-attachment";
import { widgetAddress } from "../../contracts/widgets/widget-address";

export interface ArtifactCommandContext {
  readonly artifactId: string;
  /** Only the genuine invoking session, never inferred from the artifact creator. */
  readonly callingSessionId?: string;
  /** Actual UI connection, independent of conversation linkage. Background calls omit it. */
  readonly windowConnectionId?: number;
  /** The caller's own `artifacts.command`, which keeps the limits of that agent. */
  readonly byAgent?: boolean;
}

/** What backend code runs without a window or a chat. */
const backendCommands = (): readonly WidgetCommand[] => {
  const descriptions = new Map(backendAgentTools().map((tool) => [tool.command, tool.summary]));
  return [
    ...BackendAgentInvocation.members.map((member) => ({
      command: member.fields.name.literal,
      description:
        descriptions.get(member.fields.name.literal) ?? "Canonical backend Cake operation.",
      parameters: toDraft07JsonSchema(member.fields.arguments),
    })),
    ...backendAgentSettingsTools().map(({ command, summary, parameters }) => ({
      command,
      description: summary,
      parameters,
    })),
    ...globalArtifactOperationContracts.map((definition) => ({
      command: definition.command,
      description: definition.summary,
      parameters: toDraft07JsonSchema(definition.inputSchema),
    })),
    ...widgetAttachmentContracts.map((entry) => ({
      command: entry.command,
      description: entry.summary,
      parameters: toDraft07JsonSchema(entry.inputSchema),
    })),
    ...ArtifactHostInvocation.members.map((member) => ({
      command: member.fields.name.literal,
      description: artifactHostCommandDescriptions[member.fields.name.literal],
      parameters: toDraft07JsonSchema(member.fields.arguments),
    })),
  ];
};

// The definitions never change while Cake runs.
let backendNames: ReadonlySet<string> | undefined;

/** Its result can't depend on the window that asks. */
export const isBackendCommand = (command: string) =>
  (backendNames ??= new Set(backendCommands().map((item) => item.command))).has(command);

/** Everything a widget can run, from the same operations that Cake's own chat has. */
export const describe = Effect.fn("ArtifactCommands.describe")(function* (command?: string) {
  const chat = yield* Effect.serviceOption(WidgetCakeOperations);
  const catalog = new Map(
    [...(Option.isSome(chat) ? yield* chat.value.commands() : []), ...backendCommands()].map(
      (item) => [item.command, item],
    ),
  );
  const commands = [...catalog.values()]
    .filter((item) => isWidgetCommand(item.command))
    .map((item) => {
      const needsChat = needsChatReason(item.command);
      return needsChat ? { ...item, needsChat } : item;
    })
    .filter((item) => !command || item.command === command);
  return toJsonValue({
    ok: !command || commands.length > 0,
    commands,
    context:
      "A widget runs every command of Cake's own chat as itself, in an open view and in backend logic, with or without a chat. What it starts or sends names the widget. No chat is ever inferred from who created it.",
    limits: [
      "In a view opened from a chat, a command that names no session or project means that chat or its project.",
      "A command with needsChat works only in a view opened from a chat, and then acts for that chat. Its text names what to use instead.",
      "memory.* reads every project. Pass project: a project's name or path, or cake-chat for Cake Chat itself.",
      "A widget has no chat that a result could wake. Create or send, wait until sessions.info says that the session is idle, then read the answer with sessions.read.",
      "What only a window can do, such as opening a session or changing the appearance, uses the view's own window. Backend logic uses Cake's first window and fails if none is open. Appearance needs an open view.",
      "sessions.tool-prune and sessions.compact need an explicit session ID.",
      "Project MCP settings require a real Project Session Working Directory; global settings work without a session.",
    ],
    ...(command && !commands.length ? { error: `Unknown Cake command: ${command}` } : null),
  });
});

const caller = Effect.fn("ArtifactCommands.caller")(function* (sessionId?: string) {
  if (!sessionId) return undefined;
  if (isCakeChatSessionId(sessionId)) {
    const project = (yield* ApplicationState)
      .snapshot()
      .projects.find((item) => projectChatSessionId(item.path) === sessionId);
    return {
      kind: "cake-chat" as const,
      sessionId,
      title: project?.name ?? "Cake Chat",
      ...(project ? { projectPath: project.path, projectName: project.name } : null),
    };
  }
  const known = yield* metadata.lookup({ sessionId });
  return {
    kind: "project-session" as const,
    sessionId,
    title: known.title,
    projectPath: known.projectPath,
    projectName: known.projectName,
    workingDirectory: known.workingDirectory,
  };
});

const host = Effect.fn("ArtifactCommands.host")(function* (
  invocation: ArtifactHostInvocation,
  context: ArtifactCommandContext,
) {
  const command = invocation.name;
  switch (invocation.name) {
    case "commands.list":
      return yield* describe();
    case "commands.help":
      return yield* describe(invocation.arguments.command);
    case "filesystem.read":
    case "filesystem.write":
    case "filesystem.list": {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const input = invocation.arguments;
      if (!path.isAbsolute(input.path))
        return yield* new ArtifactCommandError({
          command,
          message: "Filesystem paths must be absolute backend-host paths.",
        });
      if (invocation.name === "filesystem.list")
        return toJsonValue({
          ok: true,
          command,
          path: input.path,
          entries: yield* fs.readDirectory(input.path),
        });
      if (invocation.name === "filesystem.read") {
        const input = invocation.arguments;
        const encoding = input.encoding ?? "utf8";
        const bytes = yield* fs.readFile(input.path);
        return toJsonValue({
          ok: true,
          command,
          path: input.path,
          encoding,
          content: encoding === "base64" ? Base64.encode(bytes) : new TextDecoder().decode(bytes),
        });
      }
      const write = invocation.arguments;
      let bytes: Uint8Array;
      if (write.encoding === "base64") {
        const decoded = Base64.decode(write.content);
        if (Result.isFailure(decoded))
          return yield* new ArtifactCommandError({ command, message: decoded.failure.message });
        bytes = decoded.success;
      } else bytes = new TextEncoder().encode(write.content);
      yield* fs.writeFile(write.path, bytes);
      return toJsonValue({ ok: true, command, path: write.path, bytesWritten: bytes.byteLength });
    }
    case "shell.run":
      return toJsonValue(yield* artifactShell.run(invocation.arguments));
    case "network.request": {
      const input = invocation.arguments;
      const client = yield* HttpClient.HttpClient;
      let request = HttpClientRequest.make(input.method ?? "GET")(input.url, {
        headers: input.headers,
      });
      if (input.body !== undefined)
        request = HttpClientRequest.bodyText(request, input.body, request.headers["content-type"]);
      const response = yield* client.execute(request);
      const encoding = input.responseEncoding ?? "utf8";
      const body =
        encoding === "base64"
          ? Base64.encode(new Uint8Array(yield* response.arrayBuffer))
          : yield* response.text;
      return toJsonValue({
        ok: true,
        command,
        status: response.status,
        headers: response.headers,
        encoding,
        body,
      });
    }
    case "chat.prompt": {
      // Resolve only the explicit destination. An actual caller is provenance, never a default target.
      const sessionId = yield* sessionReferences.resolve(
        invocation.arguments.sessionId,
        context.callingSessionId,
      );
      if (isCakeChatSessionId(sessionId)) yield* chatTargets.acquireAvailable(sessionId);
      else {
        const known = yield* metadata.lookupWithLocation({ sessionId });
        yield* projectSessions.acquireTarget(known.location, sessionId, false);
      }
      const turnId = yield* sessionChats.promptArtifact({
        ...invocation.arguments,
        sessionId,
        ...context,
      });
      return toJsonValue({ ok: true, command, sessionId, turnId, status: "admitted" });
    }
  }
});

/** Commands about the conversation that calls them. A widget has none unless its view is in one. */
const chatCommands: readonly (readonly [command: string, instead: string])[] = [
  ["session.info", "Use sessions.info with a sessionId."],
  ["session.usage", "Use sessions.usage with a sessionId."],
  ["session.set-model", "Use sessions.set-model with a sessionId."],
  ["context.status", "Use sessions.context with a sessionId."],
  ["messages.show-result", "It shows a result in the chat's reply. Show it in the widget."],
  ["sessions.fork", "It copies the calling conversation. Use sessions.create."],
  ["sessions.reply", "It answers a message that the chat received. Use sessions.send."],
  ["sessions.reports", "Only a chat receives reports. Use sessions.read with a sessionId."],
  ["sessions.deliveries", "Only a chat receives results. Use sessions.read with a sessionId."],
  ["subagents", "A subagent works for the chat that started it. Use sessions.create."],
  ["ephemeral-instructions", "They belong to one chat's context."],
];

function needsChatReason(command: string) {
  const found = chatCommands.find(([name]) => command === name || command.startsWith(`${name}.`));
  return found && `Needs a view that was opened from a chat. ${found[1]}`;
}

const isWindowCommand = (command: string) =>
  !isBackendCommand(command) && cakeChatControlTools().some((tool) => tool.command === command);

/** In a view of a chat, input that names no target means that chat or its project. */
const namesTarget = (input: JsonObject) =>
  ["sessionId", "sessionIds", "projectPath", "workspacePath", "project"].some(
    (key) => input[key] !== undefined,
  );

/** What starts or sends something. The widget is named for it, also in a view of a chat. */
const actsAsWidget: ReadonlySet<string> = new Set([
  "sessions.create",
  "sessions.send",
  "sessions.send-batch",
  "sessions.schedule",
  "sessions.abort",
  "sessions.thread",
  "sessions.close-thread",
]);

/** In a view of a chat, that chat fills in the place which the input leaves out. */
const withChatDefaults = Effect.fn("ArtifactCommands.withChatDefaults")(function* (
  command: string,
  input: JsonObject,
  chat: Effect.Success<ReturnType<typeof caller>>,
) {
  if (!chat) return input;
  if (command === "sessions.create" && input.workspacePath === undefined && chat.projectPath)
    return { ...input, workspacePath: chat.projectPath };
  if (command === "sessions.schedule" && input.sessionId === undefined)
    return { ...input, sessionId: chat.sessionId };
  if (input.sessionId === "parent")
    return { ...input, sessionId: yield* sessionReferences.resolve("parent", chat.sessionId) };
  return input;
});

const widgetCaller = Effect.fn("ArtifactCommands.widgetCaller")(function* (lineageId: string) {
  const heads = yield* (yield* ArtifactStorage).listLineageHeads();
  return {
    kind: "widget" as const,
    sessionId: widgetAddress(lineageId),
    title: heads.find(({ id }) => id === lineageId)?.latest.title ?? "Widget",
  };
});

/** Undefined if Cake Chat has no such command. */
const runChatCommand = Effect.fn("ArtifactCommands.runChatCommand")(function* (
  widget: Effect.Success<ReturnType<typeof widgetCaller>>,
  command: string,
  input: JsonObject,
  { windowConnectionId }: ArtifactCommandContext,
) {
  const chat = yield* Effect.serviceOption(WidgetCakeOperations);
  return Option.isSome(chat)
    ? yield* chat.value.invoke(
        {
          sessionId: widget.sessionId,
          title: widget.title,
          ...(windowConnectionId === undefined ? null : { windowConnectionId }),
        },
        command,
        input,
      )
    : undefined;
});

/** Undefined if the view has no window, or if the command is not one of a window. */
const runInOwnWindow = Effect.fn("ArtifactCommands.runInOwnWindow")(function* (
  command: string,
  input: JsonObject,
  { windowConnectionId }: ArtifactCommandContext,
  chat?: Effect.Success<ReturnType<typeof caller>>,
) {
  if (windowConnectionId === undefined || !isWindowCommand(command)) return undefined;
  const window = yield* (yield* RendererRequestCoordinator).requestWindowControl(
    windowConnectionId,
    { name: command, arguments: input },
    chat,
  );
  return window.handled ? window.result : undefined;
});

/** Undefined if there is no such command. */
const runAsWidget = Effect.fn("ArtifactCommands.runAsWidget")(function* (
  command: string,
  input: JsonObject,
  context: ArtifactCommandContext,
) {
  const widget = yield* widgetCaller(context.artifactId);
  // These start work through the chat's own operation, which also prepares attachments.
  if (command !== "sessions.create" && !command.startsWith("sessions.send")) {
    const result = yield* agentControl.invoke(command, input, widget, context.windowConnectionId);
    if (result !== undefined) return result;
    const shown = yield* runInOwnWindow(command, input, context);
    if (shown !== undefined) return shown;
  }
  return yield* runChatCommand(widget, command, input, context);
});

/** No Session Plugin, transcript or agent runtime is created to host an artifact. */
export const invoke: (
  command: string,
  input: JsonValue,
  context: ArtifactCommandContext,
) => Effect.Effect<
  JsonValue,
  ArtifactCommandError,
  agentControl.AgentControlServices | Scope.Scope
> = Effect.fn("ArtifactCommands.invoke")(
  function* (command: string, request: JsonValue, context: ArtifactCommandContext) {
    yield* Schema.decodeUnknownEffect(ArtifactLineageId)(context.artifactId);
    yield* Effect.try({
      try: () => {
        assertWidgetCommand(command);
        // The other session runs the command that is named here.
        if (command === "sessions.cake" && Predicate.isObject(request) && "command" in request)
          assertWidgetCommand(String(request.command));
      },
      catch: (cause) =>
        new ArtifactCommandError({
          command,
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    });
    // A widget has the IDs that its author read in results.
    const input = Schema.is(jsonObjectSchema)(request)
      ? yield* agentIds.expand(command, request)
      : request;
    if (
      command === "artifacts.replace" ||
      command === "artifacts.restore" ||
      command === "widgets.update-from-template"
    ) {
      const target = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ lineageId: ArtifactLineageId }),
      )(input);
      // These source operations cross a real session's callback boundary before
      // publication; reject self-reentry before generation or storage changes.
      yield* rejectArtifactRuntimeReentry(target.lineageId, command);
    }
    if (artifactHostCommands.has(command)) {
      const invocation = yield* Schema.decodeUnknownEffect(ArtifactHostInvocation)(
        { name: command, arguments: input },
        { onExcessProperty: "error" },
      );
      return yield* host(invocation, context);
    }
    if (command === "sessions.tool-prune" && context.callingSessionId === undefined) {
      const parsed = yield* Schema.decodeUnknownEffect(SessionToolPruneInput)(input, {
        onExcessProperty: "error",
      });
      const results = yield* sessionCompaction.toolPruneFromArtifact(parsed.sessionId);
      return toJsonValue({
        ok: results.every(
          (result) => result.status === "compacted" || result.status === "unchanged",
        ),
        command,
        results,
      });
    }
    const arguments_ = yield* Schema.decodeUnknownEffect(jsonObjectSchema)(input);
    const source = yield* caller(context.callingSessionId);
    const needsChat = needsChatReason(command);
    if (!source) {
      if (needsChat) return yield* new ArtifactCommandError({ command, message: needsChat });
      const result = yield* runAsWidget(command, arguments_, context);
      if (result !== undefined) return result;
      return yield* new ArtifactCommandError({
        command,
        message: `Unknown Cake command: ${command}. commands.list has every command of a widget. Commands that only one chat has, such as a Project Chat's merge queue, need a view opened from that chat.`,
      });
    }
    if (
      !context.byAgent &&
      !needsChat &&
      (actsAsWidget.has(command) || (namesTarget(arguments_) && !isWindowCommand(command)))
    ) {
      const target = yield* withChatDefaults(command, arguments_, source);
      const result = yield* runAsWidget(command, target, context);
      if (result !== undefined) return result;
    }
    const result = yield* agentControl.invoke(command, input, source, context.windowConnectionId);
    if (result !== undefined) return result;
    const shown = yield* runInOwnWindow(command, arguments_, context, source);
    if (shown !== undefined) return shown;
    // The session may be answering another device than the one that shows the artifact.
    if (isAppearanceControl(command, arguments_))
      return yield* new ArtifactCommandError({
        command,
        message:
          "Appearance belongs to the device that asks for it, and Cake can't tell which one that is here. Use Settings > Appearance on that device.",
      });
    const answer = isCakeChatSessionId(source.sessionId)
      ? // The full-control registry uses this real chat as its context; it is not a background identity.
        (yield* (yield* chatTargets.acquireAvailable(source.sessionId)).callCakeTool(
          command,
          arguments_,
        )).json
      : yield* projectSessions.callCakeOperation(
          { sessionId: source.sessionId },
          command,
          arguments_,
        );
    if (context.byAgent || !isUnknownCakeCommand(command, answer)) return answer;
    const widget = yield* widgetCaller(context.artifactId);
    return (yield* runChatCommand(widget, command, arguments_, context)) ?? answer;
  },
  (effect, command) =>
    effect.pipe(
      Effect.mapError((cause) =>
        cause instanceof ArtifactCommandError
          ? cause
          : new ArtifactCommandError({
              command,
              message: cause instanceof Error ? cause.message : String(cause),
            }),
      ),
    ),
);
