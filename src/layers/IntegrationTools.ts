import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { Schema, type Effect } from "effect";
import type { IntegrationResources, IntegrationTool, Options } from "../integration-sdk";
import type { ForkContinuation } from "../services/storage/SessionBindingStorage";
import {
  cakeToolDescription,
  cakeToolEnvelopeSchema,
  type CakeOperationInvocation,
} from "../contracts/agent/cake-operation";
import type { RuntimeOperationApi } from "../contracts/agent/cake-operation-api";
import type { CakeOperationHost } from "../contracts/agent/cake-operation-context";
import type {
  CakeOperationOptions,
  SessionReferenceControl,
} from "../contracts/agent/cake-operation-options";
import { artifactPointerSchema } from "../contracts/artifacts/artifact-contract";
import type { ChatConfiguration } from "../contracts/conversations/session-contract";
import { parentMessageBlocked, type ParentMessage } from "../contracts/conversations/agent-update";
import { showResultCommand } from "../contracts/conversations/show-result";
import { SessionCardCallId, type SessionCard } from "../contracts/conversations/session-card";
import { InterviewEntry } from "../contracts/interviews/interview";
import type {
  CakeModelLaunch,
  CakeModelSelection,
  ExplicitCakeModelSelection,
} from "../contracts/model-presets/cake-model-selection";
import { jsonValueSchema, toDraft07JsonSchema } from "../contracts/serialization/json-contract";
import type { WidgetTemplate } from "../contracts/widgets/widget-template";
import type { WidgetBrowserOutput } from "../contracts/widgets/widget-browser-output";
import type { AgentHostSession } from "../services/agent/runtime/agent-resources";
import { CakeOperationRegistry } from "../services/agent/runtime/cake-operation-registry";
import { createWidgetGuides } from "../services/agent/runtime/widget-guides";
import { sessionOperationControls } from "../services/agent/runtime/session-operation-controls";
import type { OpenSessionCards } from "../services/integrations/cards";
import { loadSkillWidgetTemplates } from "../services/pi/runtime/skill-widget-templates";
import { coordinatorCakeOperations, projectCakeOperations } from "./AgentOperations";

export interface IntegrationToolOptions extends CakeOperationOptions {
  sessionId?: string;
  sessionReferences?: SessionReferenceControl;
  messageParent?(message: ParentMessage): Promise<void>;
  fork?: ForkContinuation;
  compileArtifactBrowser?(
    language: WidgetTemplate["language"],
    source: string,
  ): Promise<WidgetBrowserOutput>;
  resolveModelSelection?(
    selection: CakeModelSelection | undefined,
    caller: ExplicitCakeModelSelection | undefined,
    launch?: CakeModelLaunch,
  ): ExplicitCakeModelSelection;
}

// The public contract doesn't grant mutation of native transcript entries or session settings.
// Do not advertise commands whose handlers require these hooks.
export const nativeOnly = new Set([
  "session.fork",
  "session.rename",
  "session.resolve",
  "session.set-model",
  "session.usage",
  "context.status",
  "context.compact",
]);
const unavailable = (): never => {
  throw new Error("Native session operation unavailable");
};

function sessionApi(
  options: IntegrationToolOptions,
  sessionId: string,
  selectionNow: () => ChatConfiguration | undefined,
): RuntimeOperationApi {
  const controls = sessionOperationControls(
    options,
    (selection, launch) => {
      if (options.resolveModelSelection)
        return options.resolveModelSelection(selection, selectionNow(), launch);
      if (Schema.is(Schema.String)(selection))
        throw new Error("Model preset resolution is unavailable");
      if (!selection) throw new Error("Select a model for this session");
      return selection;
    },
    () => ({ usedTokens: null, windowTokens: null }),
  );
  return {
    ...controls,
    async info() {
      const current = selectionNow();
      const control = options.currentSessionControl;
      const family = (await control?.readPolicy())?.family;
      return Schema.decodeUnknownSync(jsonValueSchema)({
        sessionId,
        workspacePath: options.cwd,
        resolved: control?.resolved() ?? false,
        ...(current ? { model: current } : null),
        ...(family ? { family } : null),
      });
    },
    usage: unavailable,
    contextStatus: unavailable,
    compact: unavailable,
    rename: unavailable,
    forkSession: unavailable,
    setModel: unavailable,
    setResolved: unavailable,
  };
}

const parentInput = Schema.Struct({
  text: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(16000)),
  blocked: Schema.optionalKey(Schema.Boolean.annotate({ description: parentMessageBlocked })),
});

export const widgetTemplates = (
  skills: () => Promise<NonNullable<IntegrationResources["skills"]>>,
  compile: IntegrationToolOptions["compileArtifactBrowser"],
) =>
  loadSkillWidgetTemplates(
    async () => (await skills()).map(({ name, path }) => ({ name, baseDir: dirname(path) })),
    compile,
  );

interface RunningCall {
  readonly controller: AbortController;
  /** The integration named its own transcript row and can receive images. */
  readonly identified: boolean;
  /** Turns running when the call began. */
  readonly turnIds: readonly string[];
  /** Whether the user is being asked right now. */
  waiting: boolean;
  /** Those turns have ended, so an answer would reach nobody. */
  ended: boolean;
}

interface IntegrationToolGrant {
  readonly tools: IntegrationTool[];
  /** Ends every call still running, including one waiting for the user. */
  readonly interruptCalls: () => void;
  readonly closeQuestions: (ended: (turnIds: readonly string[]) => boolean) => void;
  /** The agent no longer has the results of its earlier calls. */
  readonly forgetResults: () => void;
  readonly offers: (command: string) => boolean;
}

const turnEnded = () => new Error("The turn that asked this question has ended");

/** Every tool closes over Cake's authenticated session, never a caller-supplied session ID. */
export function createIntegrationTools(input: {
  readonly options: IntegrationToolOptions;
  readonly lifetime: AbortSignal;
  readonly selectionNow: () => ChatConfiguration | undefined;
  readonly session: () => AgentHostSession | undefined;
  /** Skills whose widget templates the agent may use. */
  readonly templateSkills: () => Promise<NonNullable<IntegrationResources["skills"]>>;
  readonly cards?: OpenSessionCards;
  readonly execute: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
}): IntegrationToolGrant {
  const { options, lifetime, selectionNow, cards, execute } = input;
  const { sessionId, messageParent: send } = options;
  const calls = new Map<string, RunningCall>();
  /** Rows that a result can still reach after its call, such as a widget that took longer. */
  const rows = new Set<string>();
  const tools: IntegrationTool[] = [];
  const interruptCalls = () => {
    for (const { controller } of calls.values())
      controller.abort(new Error("The turn was stopped"));
  };
  const closeQuestions: IntegrationToolGrant["closeQuestions"] = (ended) => {
    for (const call of calls.values()) {
      if (call.ended || !ended(call.turnIds)) continue;
      call.ended = true;
      if (call.waiting) call.controller.abort(turnEnded());
    }
  };

  // A fork offers its parent's tools and no other.
  if (send && !options.fork) {
    const deliver = async (value: Options, signal?: AbortSignal) => {
      lifetime.throwIfAborted();
      signal?.throwIfAborted();
      await send(Schema.decodeUnknownSync(parentInput)(value));
      return { delivered: true };
    };
    tools.push({
      name: "message_parent",
      description:
        "Send a substantive progress update, blocker or question to the parent. Final results are delivered automatically.",
      parameters: toDraft07JsonSchema(parentInput),
      execute: deliver,
      async call(value, { signal }) {
        return {
          value: await deliver(value, signal),
          content: [{ type: "text", text: "Delivered." }],
        };
      },
    });
  }
  const guides = createWidgetGuides(options.readWidgetGuide);
  let registry: CakeOperationRegistry | undefined;
  const grant = {
    tools,
    interruptCalls,
    closeQuestions,
    forgetResults: guides.forget,
    offers: (command: string) => registry?.offers(command) === true,
  };
  if (!sessionId) return grant;

  const save = async (card: SessionCard) => {
    // Without the integration's own row ID there is no row to put a card on.
    if (cards && rows.has(card.callId)) await execute(cards.record(card));
  };
  const host: CakeOperationHost = {
    origin: (toolCallId) => ({ assistantEntryId: toolCallId, toolCallId }),
    async appendEntry(type, data) {
      if (type === "cake.artifact/v1") {
        const pointer = Schema.decodeUnknownSync(artifactPointerSchema)(data);
        if (pointer.origin)
          await save({ kind: "artifact", callId: pointer.origin.toolCallId, pointer });
      } else if (type === "cake.interview/v1") {
        const { id, request } = Schema.decodeUnknownSync(InterviewEntry)(data);
        await save({ kind: "interview", callId: id, request });
      } else throw new Error(`Unsupported integration card ${type}`);
    },
    async settleInterview(result) {
      const card = cards?.cards.get(result.interviewId);
      // An accepted answer is kept even if its turn ended a moment later.
      if (cards && card?.kind === "interview") await execute(cards.record({ ...card, result }));
    },
  };
  // The session's own agent writes widgets. Removing the Pi specialist here, rather than
  // choosing at call time, leaves no path from an integration's tools to a Pi model.
  const owned: IntegrationToolOptions = {
    ...options,
    generateInlineWidget: undefined,
    reviseInlineWidget: undefined,
    async requireImageResults(toolCallId) {
      if (!calls.get(toolCallId)?.identified)
        throw new Error(
          "Building a widget returns a screenshot that must be checked. This integration calls Cake with execute(), which cannot return images; it must use call().",
        );
      const session = input.session();
      if (session && !(await execute(session.acceptsImages)))
        throw new Error(
          "Building a widget needs a model that can see images, to check the screenshot. This session's model is text-only.",
        );
    },
  };
  const api = sessionApi(options, sessionId, selectionNow);
  const resolveWidgetTemplate = widgetTemplates(
    input.templateSkills,
    options.compileArtifactBrowser,
  );
  const granted = options.globalControl
    ? coordinatorCakeOperations(owned)({
        host,
        resolveWidgetTemplate,
        sessionId,
        resolveModel: api.resolveModelSelection,
        info: api.info,
        usage: unavailable,
        contextStatus: unavailable,
        setModel: unavailable,
      })
    : projectCakeOperations(owned)({
        host,
        api: () => api,
        sessionId: () => sessionId,
        resolveWidgetTemplate,
      });
  const definitions = granted.filter(
    ({ command }) =>
      !nativeOnly.has(command) &&
      !(options.globalControl && !options.chatMemory && command === "todos.create"),
  );
  if (!definitions.length && !options.fork) return grant;
  const operations = new CakeOperationRegistry(definitions, options.sessionReferences);
  registry = operations;
  const showsResults = definitions.some(({ command }) => command === showResultCommand);
  const invoke = async (
    value: Options,
    callId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<CakeOperationInvocation> => {
    const toolCallId =
      callId === undefined ? randomUUID() : Schema.decodeUnknownSync(SessionCardCallId)(callId);
    if (calls.has(toolCallId)) throw new Error(`Tool call ${toolCallId} is already running`);
    const controller = new AbortController();
    const call: RunningCall = {
      controller,
      identified: callId !== undefined,
      turnIds: input.session()?.runningTurns() ?? [],
      waiting: false,
      ended: false,
    };
    calls.set(toolCallId, call);
    if (call.identified) rows.add(toolCallId);
    try {
      const invocation = await operations.invoke(value, {
        runtime: { sessionId },
        toolCallId,
        ...(call.identified && cards ? null : { withoutRow: true as const }),
        signal: AbortSignal.any([lifetime, controller.signal, ...(signal ? [signal] : [])]),
        async waitForPerson(wait) {
          if (call.ended) throw turnEnded();
          call.waiting = true;
          try {
            return await wait();
          } finally {
            call.waiting = false;
          }
        },
      });
      // An unknown command returns help instead of failing.
      if (value.command === showResultCommand && showsResults)
        await save({ kind: "show-result", callId: toolCallId });
      return invocation;
    } finally {
      calls.delete(toolCallId);
    }
  };
  tools.push({
    name: "cake",
    description: cakeToolDescription,
    parameters: toDraft07JsonSchema(cakeToolEnvelopeSchema),
    async call(value, { callId, signal }) {
      const invocation = await invoke(value, callId, signal);
      const guide = await guides.after(invocation);
      return {
        content: guide
          ? [...invocation.content, { type: "text", text: guide }]
          : invocation.content,
        value: invocation.json,
      };
    },
    async execute(value, signal) {
      return (await invoke(value, undefined, signal)).structuredContent;
    },
  });
  return grant;
}
