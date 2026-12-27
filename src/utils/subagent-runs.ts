import { Option, Schema } from "effect";
import { ResolvedAgentModel as resolvedAgentModelSchema } from "../contracts/subagents/subagent-data";
import { isShortId, knownIds } from "../contracts/project-sessions/session-reference";
import { toolOperationName } from "./cake-tool";
import {
  sessionUsageSchema,
  type SessionUsage,
  type UiPart,
} from "../contracts/conversations/session-contract";

const statusSchema = Schema.Literals(["queued", "running", "complete", "error", "aborted"]);
/** In a tool call or its text the ID can be short. Cake's own reports have the full one. */
export const SubagentHandle = Schema.Union([
  Schema.String.check(Schema.isUUID()),
  Schema.String.check(Schema.makeFilter(isShortId)),
]);
const runPayloadFields = {
  handleId: Schema.optionalKey(SubagentHandle),
  task: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(statusSchema),
  resolvedModel: Schema.optionalKey(resolvedAgentModelSchema),
  fastMode: Schema.optionalKey(Schema.Boolean),
  streaming: Schema.optionalKey(Schema.Boolean),
  usage: Schema.optionalKey(sessionUsageSchema),
  error: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  failurePhase: Schema.optionalKey(Schema.Literal("start")),
};
const runPayloadSchema = Schema.Struct(runPayloadFields);
const gatewayInputSchema = Schema.Struct({ input: Schema.Unknown });
const payloadSchema = Schema.Struct({
  ...runPayloadFields,
  tasks: Schema.optionalKey(Schema.Array(runPayloadSchema)),
  latest: Schema.optionalKey(runPayloadSchema),
  results: Schema.optionalKey(Schema.Array(runPayloadSchema)),
  completed: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  total: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});

type RunPayload = typeof runPayloadSchema.Type;
type Payload = typeof payloadSchema.Type;
type ToolPart = Extract<UiPart, { kind: "tool" }>;

export interface SubagentRun {
  key: string;
  anchorPartId: string;
  handleId?: string;
  task: string;
  /** Generated short label; callers fall back to a task preview. */
  title?: string;
  status: "queued" | "running" | "complete" | "error" | "aborted";
  resolvedModel?: typeof resolvedAgentModelSchema.Type;
  fastMode?: boolean;
  streaming: boolean;
  parts: UiPart[];
  usage?: SessionUsage;
  error?: string;
  released: boolean;
  available: boolean;
  failurePhase?: "start";
}

function payload(value?: string): Payload | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    const gateway = Schema.decodeUnknownOption(gatewayInputSchema)(parsed);
    return Option.getOrUndefined(
      Schema.decodeUnknownOption(payloadSchema)(
        Option.isSome(gateway) ? gateway.value.input : parsed,
      ),
    );
  } catch {
    return undefined;
  }
}

function settledStatus(payloadStatus: RunPayload["status"], partState: ToolPart["state"]) {
  if (payloadStatus !== "running" && payloadStatus !== "queued")
    return payloadStatus ?? (partState === "error" ? "error" : "complete");
  if (partState === "running" || partState === "approval") return payloadStatus;
  if (partState === "error") return "error" as const;
  if (partState === "interrupted" || partState === "denied") return "aborted" as const;
  return "complete" as const;
}

function runFromPayload(
  value: RunPayload,
  fullHandle: (handleId: string) => string,
  anchorPartId: string,
  partState: ToolPart["state"],
  fallback?: RunPayload,
  index = 0,
): SubagentRun {
  const named = value.handleId ?? fallback?.handleId;
  const handleId = named === undefined ? undefined : fullHandle(named);
  return {
    key: handleId ?? `${anchorPartId}:${index}`,
    anchorPartId,
    handleId,
    task: value.task ?? fallback?.task ?? `Delegated task ${index + 1}`,
    status: settledStatus(value.status ?? fallback?.status, partState),
    resolvedModel: value.resolvedModel ?? fallback?.resolvedModel,
    fastMode: value.fastMode ?? fallback?.fastMode,
    streaming: false,
    parts: [],
    usage: value.usage ?? fallback?.usage,
    error: value.error ?? fallback?.error,
    released: false,
    available: false,
    failurePhase: value.failurePhase,
  };
}

/** Reconstructs worker labels and outcomes, never the worker's transcript. */
export function historicalSubagentRuns(parts: readonly UiPart[]) {
  const runs = new Map<string, SubagentRun>();
  const startByHandle = new Map<string, { part: ToolPart; request?: Payload; output?: Payload }>();
  const calls = new Map<UiPart, { request?: Payload; output?: Payload }>();
  const handles: string[] = [];
  for (const part of parts) {
    if (part.kind === "text" && part.subagentReport) handles.push(part.subagentReport.handleId);
    if (part.kind !== "tool" || !toolOperationName(part)?.startsWith("subagents.")) continue;
    const call = { request: payload(part.input), output: payload(part.output) };
    calls.set(part, call);
    for (const value of [call.request, call.output])
      for (const run of [value, value?.latest, ...(value?.results ?? [])])
        if (run?.handleId) handles.push(run.handleId);
  }
  const fullHandle = knownIds(handles);

  for (const part of parts) {
    if (part.kind === "text" && part.subagentReport) {
      const run = runs.get(part.subagentReport.handleId);
      if (run) {
        run.status = part.subagentReport.status;
        run.failurePhase = part.subagentReport.failurePhase;
        if (run.status === "error") run.error = part.text;
      }
    }
    if (part.kind !== "tool") continue;
    const operation = toolOperationName(part);
    const { request, output } = calls.get(part) ?? {};
    if (operation === "subagents.run") {
      const source = output ?? request;
      if (!source) continue;
      const run = runFromPayload(source, fullHandle, part.id, part.state, request);
      runs.set(run.key, run);
      continue;
    }
    if (operation === "subagents.start") {
      const source = output ?? request;
      if (!source) continue;
      const run = runFromPayload(source, fullHandle, part.id, part.state, request);
      if (
        run.handleId &&
        part.state === "success" &&
        (source.status === "queued" || source.status === "running")
      )
        run.status = source.status;
      if (!run.handleId) {
        run.status =
          part.state === "error" || output?.error
            ? "error"
            : part.state === "running"
              ? "running"
              : "aborted";
        run.error =
          output?.error ?? output?.message ?? (part.state === "error" ? part.output : undefined);
      }
      runs.set(run.key, run);
      if (run.handleId) startByHandle.set(run.handleId, { part, request, output });
      continue;
    }
    if (operation === "subagents.wait" || operation === "subagents.completion") {
      const named = output?.handleId ?? request?.handleId;
      if (!named || !output) continue;
      const handleId = fullHandle(named);
      const start = startByHandle.get(handleId);
      const fallback = start?.request ?? start?.output;
      const run = runFromPayload(
        output,
        fullHandle,
        start?.part.id ?? part.id,
        part.state,
        fallback,
      );
      runs.set(run.key, run);
      continue;
    }
    if (operation === "subagents.close") {
      const handleId = request?.handleId;
      const run = handleId ? runs.get(fullHandle(handleId)) : undefined;
      if (run && part.state === "success") run.released = true;
      continue;
    }
    if (operation === "subagents.parallel") {
      const results = output?.results ?? (output?.latest ? [output.latest] : []);
      const requestedTasks = request?.tasks ?? [];
      const sources = results.length > 0 ? results : requestedTasks;
      sources.forEach((source, index) => {
        const run = runFromPayload(
          source,
          fullHandle,
          part.id,
          part.state,
          requestedTasks[index],
          index,
        );
        runs.set(run.key, run);
      });
    }
  }
  return [...runs.values()];
}

export function subagentHandleFromTool(part: ToolPart | undefined) {
  if (!part) return undefined;
  return payload(part.output)?.handleId ?? payload(part.input)?.handleId;
}
