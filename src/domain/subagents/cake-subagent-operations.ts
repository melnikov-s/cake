import { Schema } from "effect";
import { ParentContinuation } from "../../contracts/conversations/parent-continuation";
import { replyOrNotificationRule } from "../../contracts/conversations/result-delivery";
import { inputRefsSchema } from "../../contracts/conversations/task-input";
import { messageRefsSchema } from "../../contracts/conversations/message-reference";
import { confirmSharedRunField, sharedRunGuidance } from "../../contracts/conversations/shared-run";
import type {
  CakeModelSelection,
  ExplicitCakeModelSelection,
  CakeModelLaunch,
} from "../../contracts/model-presets/cake-model-selection";
import { type JsonObject, type JsonValue } from "../../contracts/serialization/json-contract";
import type { AgentOperationControl } from "../../contracts/agent/cake-operation-options";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import type { SubagentTaskInput as DomainSubagentTaskInput } from "../../contracts/subagents/subagent-data";
import {
  parallelSubagentSchema,
  subagentTaskSchema,
  type SubagentTaskInput,
} from "../../contracts/subagents/subagent-tool-input";

export function createAgentControlOperations(
  control: AgentOperationControl,
  parentSessionId: () => string | undefined,
  resolveModel: (
    selection: CakeModelSelection | undefined,
    launch: CakeModelLaunch,
  ) => ExplicitCakeModelSelection,
  projectAware = false,
): CakeOperationDefinition[] {
  const promptSchema = Schema.Struct({
    continuation: Schema.optionalKey(ParentContinuation),
    handleId: Schema.String.check(Schema.isUUID()),
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(262_144)),
    inputRefs: Schema.optionalKey(inputRefsSchema),
    messageRefs: Schema.optionalKey(messageRefsSchema),
  });
  const handleSchema = Schema.Struct({ handleId: Schema.String.check(Schema.isUUID()) });
  const guidance = [
    projectAware
      ? "Subagents are parent-owned read-only investigators, not Project Sessions or human Side Chats. They need no user request; your system prompt says when to use one. A fresh worker sees nothing of the chat: give it a short, self-contained task. Use sessions.fork only when a brief can't carry the context. For a requested different model, pass model here. Code changes go to sessions.create; return findings for handoff, never expand research into coding."
      : "Subagents are private, hidden, bounded workers—not full Project Sessions. A request for a child session, related session, or Session Family member is not subagent delegation; use sessions.create-child instead.",
    projectAware
      ? 'For a project, pass its registered root as projectPath (projects.list) and resolve ambiguous identity first. Omit it for research about no project; never choose an arbitrary repository. Launch asynchronously: continuation "resume" when the user is waiting for the answer or work depends on it, "none" (notification) for background work.'
      : "Use subagents only when the user explicitly requested delegation, subagents, or parallel agent work, or while voice mode is on: then hand over what takes more than one quick call.",
    `Use subagents.start asynchronously. continuation: "resume" (default, reply) queues a parent turn with the result; "none" (notification) puts the quiet report in the pending batch. ${replyOrNotificationRule} Both owe a result, including linked results. Resume queues behind active parent work, never steers it. Do not poll. Blocking run/parallel/wait return the result directly instead of adding a continuation; earlierAnswers holds the answers of turns before the last. Follow-ups inherit the choice unless overridden; immediate message_parent blockers/questions are unchanged.`,
    "Use subagents.run, subagents.parallel, or subagents.wait only when the user explicitly requires the parent turn to block on delegated work.",
    projectAware
      ? "A read-only worker starts with its tools and a few rules: no AGENTS.md, personal instructions or skills. Put any project rule that matters in the task, and name a skill's file there if it should use one. With projectPath it works in the registered root, on Pi with extensions and MCP. Web: Claude workers can search and fetch in both modes. Pi has no web search of its own; it comes from MCP or extensions, which Pi workers get only with projectPath. Otherwise they can only fetch known URLs with bash. Disclose limits; never invent retrieved evidence. Both modes refuse mutations by default, including shell/MCP writes. For explicitly user-authorized bounded operations, including non-project file/config edits, launch a fresh worker with allowMutations: true and exact task, absolute targets, limits and checks. Omit projectPath for non-project work; no project registration or standalone session is required. Worker paths/home belong to Cake's backend host, not necessarily the frontend user's machine; clarify ambiguous local-config requests before writes. Never edit Cake/Pi managed settings or credentials, infer blanket permission, or use this as a project implementation workaround. The worker must report all changes and avoid shared-branch Git mutations unless explicitly instructed. An existing handle cannot gain this flag. These are prompt policies, not a sandbox. Project code implementation belongs in a normal Project Session."
      : "Each subagent has read, bash, edit, write, and one bounded message_parent tool, but no Cake controls, project instructions, skills, or recursive delegation.",
    projectAware
      ? "Handles are parent-owned and available for related follow-ups until explicitly closed or expired while idle; turns have no time limit and an active turn is never expired. Handles, exact grants and native history survive backend restart. Safe unfinished work resumes; uncertain tool effects require review rather than replay. Follow-ups are asynchronous; detailed live activity is not retained in Cake Chat history."
      : "Handles are parent-owned and remain available for follow-up until explicitly closed; parallel batches contain at most eight tasks.",
    "Pass todoId to attach supporting findings to the existing open outcome; carry it into implementation/review. Subagent completion never resolves required Project Sessions.",
    "Attachments are not inherited. Pass exact IDs in inputRefs on tasks/follow-ups to grant access. Forwarding shares metadata only; attachments.read reads text/native pixels. Never substitute storage paths or describe unseen images.",
    "Pass exact Cake links in messageRefs to share source identities without reading/paraphrasing. Workers can read only selected refs. Forwarding neither reads message bodies nor grants attachment contents.",
    projectAware
      ? "Omit model unless requested; Cake Chat workers use the user's Subagent default model setting (current model by default). Explicit model overrides it."
      : "Omit model unless the user explicitly asks for a specific model. When omitted, a subagent uses the configured default model preset's complete settings (provider, model, thinking level, and Fast mode; see models.list), not the calling session's current model. Only when no default preset is configured does it use the calling session's current settings.",
  ];
  const resolveTask = (input: SubagentTaskInput): DomainSubagentTaskInput => {
    // An omitted model follows the user's Subagent default model setting.
    const model = resolveModel(input.model, "subagent");
    return {
      ...input,
      model: {
        prefer: "exact",
        ...(model.integration ? { integration: model.integration } : null),
        ...(model.options ? { options: model.options } : null),
        provider: model.provider,
        modelId: model.modelId,
        thinkingLevel: model.thinkingLevel,
      },
      fastMode: model.fastMode,
      ...(model.preset ? { preset: model.preset } : null),
    };
  };
  const operation = <Input>(definition: {
    command: string;
    summary: string;
    schema: Schema.ConstraintDecoder<Input, never>;
    example: JsonObject;
    run(
      input: Input,
      parent: string,
      signal: AbortSignal,
      onUpdate?: (value: JsonValue) => void,
      anchorPartId?: string,
    ): Promise<JsonValue>;
  }): CakeOperationDefinition => ({
    command: definition.command,
    topic: "subagents",
    summary: definition.summary,
    guidance: ["subagents.start", "subagents.run", "subagents.parallel"].includes(
      definition.command,
    )
      ? guidance
      : definition.command === "subagents.follow-up"
        ? [
            'Follow-ups are asynchronous on every caller surface and inherit the handle continuation choice. Override with "resume" (reply) when the user is waiting on the answer or "none" (notification) for background work; waiting requires an explicit user request and subagents.wait.',
            "Use subagents.follow-up for evidence or updates to queued, running or idle workers. Updates queue without interrupting active work, aborting, restarting or creating a human Side Chat. No agent subagents.steer operation is exposed.",
            "inputRefs and messageRefs grant only the intended worker access under the parent's existing authority; they do not read content. Outbound delivery is queued follow-up, separate from continuation/result delivery. An update to a queued or running worker joins its current run: one report arrives when all its queued turns end, with the final answer of every turn, oldest first, each with its own ref. If the update fails or is stopped, answers finished before it still arrive, with how it ended. To an idle worker it starts a new run with its own report.",
            ...guidance.slice(5, 9),
          ]
        : [
            ...guidance.slice(5, 6),
            ...(definition.command === "subagents.abort" ? [sharedRunGuidance] : []),
            ...(definition.command === "subagents.close"
              ? ["If other people are using the worker's run, it goes on without Cake."]
              : []),
          ],
    inputSchema: definition.schema,
    examples: [{ input: definition.example }],
    result:
      "A bounded handle, activity projection, or final delegated result with attributed usage. Start and follow-up receipts do not repeat the task.",
    limitations: [
      projectAware
        ? "Subagents can message only their parent and cannot delegate. Their Cake commands only read: always what inputRefs and messageRefs share. A Project Chat's read-only worker whose projectPath is that project also reads its to-dos and saved conversations, with todos.list, todos.read, memory.search, memory.query, memory.discussed and memory.read; not other projects, side chats or memory.recall. Workers without projectPath, with allowMutations or from global Cake Chat don't get those: put what they need from there in the task."
        : "Subagents can message only their parent and cannot use Cake application controls, to-dos and memory included, or delegate further work.",
    ],
    async execute(input, context) {
      const parent = parentSessionId();
      if (!parent) throw new Error("The parent Cake session is not ready");
      // SAFETY: CakeOperationRegistry parsed input with this definition's schema.
      return definition.run(
        input as Input,
        parent,
        context.signal,
        context.onUpdate,
        `tool-${context.toolCallId}`,
      );
    },
  });
  return [
    operation({
      command: "subagents.run",
      summary: "Run worker; block caller",
      schema: subagentTaskSchema,
      example: {
        task: "Inspect the authentication flow",
      },
      run: (input, parent, signal, onUpdate, anchor) =>
        control.run(resolveTask(input), parent, signal, onUpdate, anchor),
    }),
    operation({
      command: "subagents.start",
      summary: "Start asynchronous investigator",
      schema: subagentTaskSchema,
      example: projectAware
        ? {
            task: "Explain the authentication flow with file/line evidence",
            projectPath: "/registered/project",
          }
        : { task: "Monitor the test run", continuation: "none" },
      run: (input, parent, signal, _onUpdate, anchor) =>
        control.start(resolveTask(input), parent, signal, anchor),
    }),
    operation({
      command: "subagents.parallel",
      summary: "Run up to eight workers; block",
      schema: parallelSubagentSchema,
      example: {
        tasks: [
          {
            task: "Inspect tests",
          },
        ],
      },
      run: (input, parent, signal, onUpdate, anchor) =>
        control.parallel({ tasks: input.tasks.map(resolveTask) }, parent, signal, onUpdate, anchor),
    }),
    operation({
      command: "subagents.follow-up",
      summary: "Queue worker follow-up",
      schema: promptSchema,
      example: { handleId: "00000000-0000-4000-8000-000000000000", text: "Also inspect callers" },
      run: (input, parent, signal) =>
        control.prompt({ ...input, delivery: "follow-up" }, parent, signal),
    }),
    operation({
      command: "subagents.wait",
      summary: "Wait for worker; block",
      schema: handleSchema,
      example: { handleId: "00000000-0000-4000-8000-000000000000" },
      run: (input, parent, signal, onUpdate) =>
        control.wait(input.handleId, parent, signal, onUpdate),
    }),
    operation({
      command: "subagents.abort",
      summary: "Stop worker",
      schema: Schema.Struct({ ...handleSchema.fields, ...confirmSharedRunField }),
      example: { handleId: "00000000-0000-4000-8000-000000000000" },
      run: (input, parent) => control.abort(input.handleId, parent, input.confirmSharedRun),
    }),
    operation({
      command: "subagents.close",
      summary: "Release worker",
      schema: handleSchema,
      example: { handleId: "00000000-0000-4000-8000-000000000000" },
      run: (input, parent) => control.close(input.handleId, parent),
    }),
  ];
}
