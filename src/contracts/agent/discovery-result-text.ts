import { Option, Schema } from "effect";
import { describeWaitsFor } from "../../utils/trigger-text";
import { AutomationSummary } from "../automations/automation-data";
import { SessionRoster } from "../project-sessions/session-roster";
import { sessionRoster } from "./session-roster-text";
import { WorkflowRoster } from "../project-sessions/workflow-roster";
import { workflowRosterText } from "./workflow-roster-text";
import { TaskInputReference } from "../conversations/task-input";
import { MessageListResult } from "../conversations/message-reference";
import type { JsonValue } from "../serialization/json-contract";
import { IntegrationOption } from "../models/integration-model-data";
import { DiagnosticsSearchOutput, type DiagnosticDetail } from "../diagnostics/diagnostics-search";
import { SettingsListOutput } from "../application/settings-catalog";
import { memoryResultText } from "../cake-chats/memory-result-text";
import { cell, row, type Cell } from "./text-table";

export const compactDiscoveryGuidance =
  "Text uses tab-separated metadata rows: 1/0 booleans, - absent. Cells with tabs/newlines/quotes/backslashes are JSON-quoted. next=N continues with offset; after=ID with after. Declared structured results stay unchanged.";

// These are display projections, not replacement output/storage contracts. Session
// identity fields may already be shortened or task-input metadata redacted.
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const page = { total: count, nextOffset: Schema.NullOr(count) };
const projects = Schema.Struct({
  ...page,
  projects: Schema.Array(
    Schema.Struct({ path: Schema.String, name: Schema.String, projectChatId: Schema.String }),
  ),
});
const family = Schema.Struct({
  ...page,
  familyId: Schema.String,
  rootSessionId: Schema.String,
  currentSessionId: Schema.String,
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      familyParentSessionId: Schema.optionalKey(Schema.String),
      status: Schema.String,
      title: Schema.String,
    }),
  ),
});
const reports = Schema.Struct({
  ...page,
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      admissions: count,
      source: Schema.optionalKey(
        Schema.Struct({
          sessionId: Schema.String,
          handleId: Schema.optionalKey(Schema.String),
          status: Schema.optionalKey(Schema.String),
          task: Schema.optionalKey(Schema.String),
          title: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
});
const models = Schema.Struct({
  ...page,
  presets: Schema.Array(Schema.Struct({ name: Schema.String, default: Schema.Boolean })),
  integrations: Schema.optionalKey(
    Schema.Array(Schema.Struct({ integration: Schema.String, name: Schema.String })),
  ),
});
const integrationModels = Schema.Struct({
  ...page,
  integration: Schema.String,
  name: Schema.String,
  default: Schema.Struct({ uses: Schema.NullOr(Schema.String) }),
  options: Schema.Array(IntegrationOption),
  models: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      available: Schema.Boolean,
      model: Schema.Struct({ provider: Schema.String, modelId: Schema.String }),
      options: Schema.Array(IntegrationOption),
    }),
  ),
});
const attachments = Schema.Struct({
  references: Schema.Array(
    TaskInputReference.pipe(
      Schema.fieldsAssign({
        reference: TaskInputReference.fields.id,
        deepLink: Schema.String,
      }),
    ),
  ),
  nextAfter: Schema.NullOr(TaskInputReference.fields.id),
});
const automations = Schema.Struct({
  ...page,
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      state: Schema.Struct({ _tag: Schema.String }),
      activity: Schema.Struct({ runningSessions: count, queuedOccurrences: count }),
      context: Schema.TaggedUnion({ Global: {}, Project: { projectPath: Schema.String } }),
      nextScheduledAt: Schema.optionalKey(Schema.String),
      waitsFor: AutomationSummary.fields.waitsFor,
      lastRun: Schema.optionalKey(
        Schema.Struct({ outcome: Schema.String, finishedAt: Schema.String }),
      ),
    }),
  ),
});
const automationHistory = Schema.Struct({
  ...page,
  occurrences: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      automationId: Schema.String,
      occurredAt: Schema.String,
      source: Schema.Struct({
        _tag: Schema.String,
        sourceSessionId: Schema.optionalKey(Schema.String),
        requestedBySessionId: Schema.optionalKey(Schema.String),
      }),
      disposition: Schema.Struct({
        _tag: Schema.String,
        reason: Schema.optionalKey(Schema.String),
      }),
    }),
  ),
  runs: Schema.Array(
    Schema.Struct({
      occurrenceId: Schema.String,
      sessionId: Schema.String,
      status: Schema.Struct({ _tag: Schema.String }),
    }),
  ),
});
const todos = Schema.Struct({
  ...page,
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      revision: count,
      state: Schema.String,
      title: Schema.String,
      needsAttention: Schema.Boolean,
      attentionReason: Schema.optionalKey(Schema.String),
      attentionRequestId: Schema.optionalKey(Schema.String),
      remainingWork: Schema.optionalKey(Schema.String),
      heldOpen: Schema.optionalKey(Schema.Boolean),
      snoozedUntil: Schema.optionalKey(Schema.String),
      sessions: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            sessionId: Schema.String,
            resolved: Schema.NullOr(Schema.Boolean),
            reason: Schema.optionalKey(Schema.String),
          }),
        ),
      ),
    }),
  ),
});
const readTodos = Schema.Struct({
  ...page,
  items: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
  failed: Schema.Array(Schema.Struct({ id: Schema.String, error: Schema.String })),
});
type TodoRow = (typeof todos.Type)["items"][number];
/** Few to-dos have these, so a column appears only on a page where at least one does. */
const todoColumns: ReadonlyArray<readonly [name: string, value: (item: TodoRow) => Cell]> = [
  [
    "needsAttention",
    // A kept reason of an answered request must not look like an open one.
    (item) => (item.needsAttention || item.attentionReason ? item.needsAttention : undefined),
  ],
  ["attentionReason", (item) => item.attentionReason],
  ["attentionRequestId", (item) => item.attentionRequestId],
  ["remainingWork", (item) => item.remainingWork],
  ["heldOpen", (item) => item.heldOpen],
  ["snoozedUntil", (item) => item.snoozedUntil],
  [
    "sessions",
    (item) =>
      item.sessions
        ?.map(({ sessionId, resolved, reason }) => {
          const state = resolved === null ? "unknown" : resolved ? "resolved" : "unresolved";
          return `${sessionId}=${state}${reason ? ` (${reason})` : ""}`;
        })
        .join(", ") || undefined,
  ],
];
const settingsList = Schema.Struct({ value: SettingsListOutput });
const error = Schema.Struct({ ok: Schema.Literal(false) });

/** Setting values stay literal: true/false and null, objects as compact JSON. */
function valueCell(value: JsonValue | undefined): string {
  if (value === undefined) return "-";
  if (Schema.is(Schema.String)(value)) return cell(value);
  return JSON.stringify(value);
}

const heading = (noun: string, result: { total: number; nextOffset: number | null }) =>
  `${result.total} ${noun}${result.nextOffset === null ? "" : `; next=${result.nextOffset}`}`;
const table = (header: string, columns: readonly string[], rows: readonly (readonly Cell[])[]) =>
  [header, ...(rows.length ? [row(columns), ...rows.map(row)] : [])].join("\n");

const optionList = (options: readonly (typeof IntegrationOption.Type)[]) =>
  options
    .map((option) => {
      const values = option.choices?.join("|") ?? option.type;
      const fallback = option.default == null ? "" : ` (default ${valueCell(option.default)})`;
      return `${option.id}=${values}${fallback}`;
    })
    .join("; ");

/** Sections of plain lines, because a timeline is read from top to bottom. */
function diagnosticText(found: DiagnosticDetail): string {
  const section = (title: string, lines: readonly string[] | undefined) =>
    lines?.length ? [`${title}:`, ...lines] : [];
  return [
    `${found.at} ${found.kind} ${found.summary}`,
    ...(found.sessionId ? [`session ${found.sessionId}`] : []),
    ...(found.trace ? [`trace ${found.trace}`] : []),
    ...(found.fields ? [`fields ${JSON.stringify(found.fields)}`] : []),
    ...(found.error ? [`error ${JSON.stringify(found.error)}`] : []),
    ...section("timeline (start, duration, operation)", found.timeline),
    ...section("own time", found.ownTime),
    ...section("alongside", found.alongside),
    ...section(
      "log",
      found.log?.map(({ at, summary, id }) => `${at} ${summary} ${id}`),
    ),
    ...(found.evidence ? [`evidence ${JSON.stringify(found.evidence)}`] : []),
    ...(found.notes ?? []),
  ].join("\n");
}

/** Opt-in discovery text only, after authorization/redaction and identity projection.
 * The registry retains the original validated result for details and typed callers.
 * Non-discovery operations and error objects keep their existing presentation. */
export function discoveryResultText(command: string, value: JsonValue): string | undefined {
  if (Schema.is(error)(value)) return undefined;
  switch (command) {
    case "sessions.list": {
      if (Schema.is(WorkflowRoster)(value))
        return workflowRosterText(Schema.decodeUnknownSync(WorkflowRoster)(value));
      if (!Schema.is(SessionRoster)(value)) return undefined;
      return sessionRoster(value.sessions, value, value.sampledAt, true);
    }
    case "automations.list": {
      const result = Schema.decodeUnknownSync(automations)(value);
      return table(
        heading("automations", result),
        ["id", "state", "running", "queued", "context", "next", "last", "name"],
        result.items.map((item) => [
          item.id,
          item.state._tag,
          item.activity.runningSessions,
          item.activity.queuedOccurrences,
          item.context._tag === "Global" ? "global" : item.context.projectPath,
          item.nextScheduledAt ?? (item.waitsFor && describeWaitsFor(item.waitsFor)),
          item.lastRun && `${item.lastRun.outcome} ${item.lastRun.finishedAt}`,
          item.name,
        ]),
      );
    }
    case "automations.history": {
      const result = Schema.decodeUnknownSync(automationHistory)(value);
      return table(
        heading("occurrences", result),
        [
          "id",
          "automation",
          "trigger",
          "status",
          "session",
          "when",
          "sourceSession",
          "reason",
          "name",
        ],
        result.occurrences.map((item) => {
          const run = result.runs.find((candidate) => candidate.occurrenceId === item.id);
          return [
            item.id,
            item.automationId,
            item.source._tag,
            run?.status._tag ?? item.disposition._tag,
            run?.sessionId,
            item.occurredAt,
            item.source._tag === "Event"
              ? item.source.sourceSessionId
              : item.source._tag === "Manual"
                ? item.source.requestedBySessionId
                : undefined,
            "reason" in item.disposition ? item.disposition.reason : undefined,
            item.name,
          ];
        }),
      );
    }
    case "diagnostics.search": {
      const { value: found } = Schema.decodeUnknownSync(DiagnosticsSearchOutput)(value);
      return "entries" in found
        ? table(
            [
              `${heading("entries", found)} since ${found.since}`,
              ...(found.gaps ?? []).map((gap) => `gap: ${gap}`),
            ].join("\n"),
            ["at", "kind", "summary", "session", "trace", "id"],
            found.entries.map((item) => [
              item.at,
              item.kind,
              item.summary,
              item.sessionId,
              item.trace === item.id ? undefined : item.trace,
              item.id,
            ]),
          )
        : diagnosticText(found);
    }
    case "todos.list": {
      const result = Schema.decodeUnknownSync(todos)(value);
      const columns = todoColumns.filter(([, read]) =>
        result.items.some((item) => read(item) !== undefined),
      );
      return table(
        heading("to-dos", result),
        ["id", "revision", "state", "title", ...columns.map(([name]) => name)],
        result.items.map((item) => [
          item.id,
          item.revision,
          item.state,
          item.title,
          ...columns.map(([, read]) => read(item)),
        ]),
      );
    }
    // One to-do stays JSON. Of several, each field is a column if at least one of them has it.
    case "todos.read": {
      const result = Option.getOrUndefined(Schema.decodeUnknownOption(readTodos)(value));
      if (!result) return undefined;
      const filled = (field: JsonValue | undefined) =>
        field !== undefined && field !== "" && !(Array.isArray(field) && !field.length);
      const columns = [
        ...new Set([
          "id",
          "revision",
          "state",
          "title",
          "description",
          ...result.items.flatMap((item) => Object.keys(item)),
        ]),
      ].filter((name) => result.items.some((item) => filled(item[name])));
      return [
        heading("IDs", result),
        ...(result.items.length ? [row(columns)] : []),
        ...result.items.map((item) =>
          columns
            .map((name) => {
              const field = filled(item[name]) ? item[name] : undefined;
              return Schema.is(Schema.Boolean)(field) ? cell(field) : valueCell(field);
            })
            .join("\t"),
        ),
        ...(result.failed.length ? ["Not read:", row(["id", "error"])] : []),
        ...result.failed.map(({ id, error }) => row([id, error])),
      ].join("\n");
    }
    case "projects.list": {
      const result = Schema.decodeUnknownSync(projects)(value);
      return table(
        heading("projects", result),
        ["path", "name", "projectChatId"],
        result.projects.map((item) => [item.path, item.name, item.projectChatId]),
      );
    }
    case "sessions.list-family": {
      const result = Schema.decodeUnknownSync(family)(value);
      const header = `${heading("members", result)}\nfamily=${cell(result.familyId)} root=${cell(result.rootSessionId)} caller=${cell(result.currentSessionId)}`;
      return table(
        header,
        ["id", "parent", "status", "title"],
        result.sessions.map((item) => [
          item.sessionId,
          item.familyParentSessionId,
          item.status,
          item.title,
        ]),
      );
    }
    case "sessions.reports": {
      const result = Schema.decodeUnknownSync(reports)(value);
      return table(
        heading("pending reports", result),
        ["id", "admissions", "session", "handle", "status", "task"],
        result.items.map((item) => [
          item.id,
          item.admissions,
          item.source?.sessionId,
          item.source?.handleId,
          item.source?.status,
          item.source?.task ?? item.source?.title,
        ]),
      );
    }
    case "models.list": {
      if (Schema.is(integrationModels)(value)) {
        const target = JSON.stringify({ integration: value.integration });
        const uses = value.default.uses ? `, ${value.default.uses}` : "";
        return [
          `${cell(value.name)}: ${heading("models", value)}`,
          `Launch with model: ${target.slice(0, -1)},"provider":…,"modelId":…,"thinkingLevel":"off","options":{…}}. Leave out provider and modelId for its default${uses}.`,
          ...(value.options.length
            ? [`Options for every model: ${optionList(value.options)}`]
            : []),
          ...(value.models.length
            ? [row(["available", "provider", "modelId", "name", "more options"])]
            : []),
          ...value.models.map((item) =>
            row([
              item.available,
              item.model.provider,
              item.model.modelId,
              item.name,
              optionList(item.options) || undefined,
            ]),
          ),
        ].join("\n");
      }
      const result = Schema.decodeUnknownSync(models)(value);
      const presets = table(
        heading("presets", result),
        ["default", "name"],
        result.presets.map((item) => [item.default, item.name]),
      );
      if (!result.integrations?.length) return presets;
      return [
        presets,
        'Integrations; models.list {"integration":id} lists models and options',
        row(["id", "name"]),
        ...result.integrations.map((item) => row([item.integration, item.name])),
      ].join("\n");
    }
    case "attachments.list": {
      const result = Schema.decodeUnknownSync(attachments)(value);
      const header = `${result.references.length} attachments (page)${result.nextAfter === null ? "" : `; after=${cell(result.nextAfter)}`}`;
      return table(
        header,
        ["reference", "mime", "bytes", "name", "link"],
        result.references.map((item) => [
          item.reference,
          item.mimeType,
          item.byteLength,
          item.name,
          item.deepLink,
        ]),
      );
    }
    case "messages.list": {
      const result = Schema.decodeUnknownSync(MessageListResult)(value);
      const lines = [
        `${heading("messages", result)}; branch=${result.branch}`,
        ...(result.messages.length ? [row(["role", "active", "images", "timestamp", "ref"])] : []),
      ];
      if (result.messages.some((item) => item.inputRefs.length))
        lines.push("input rows: id\tmime\tbytes\tname (belong to preceding message)");
      if (result.messages.some((item) => item.sender))
        lines.push("sender rows: is the user\tname\tid (belong to preceding message)");
      for (const message of result.messages) {
        lines.push(
          row([message.role, message.active, message.hasImages, message.timestamp, message.ref]),
        );
        if (message.sender)
          lines.push(
            row(["sender", message.sender.isCurrentUser, message.sender.name, message.sender.id]),
          );
        for (const input of message.inputRefs)
          lines.push(row(["input", input.id, input.mimeType, input.byteLength, input.name]));
      }
      return lines.join("\n");
    }
    case "settings.list": {
      const result = Schema.decodeUnknownSync(settingsList)(value).value;
      if ("categories" in result)
        return [
          `${result.categories.length} categories. settings.list {"category":"…"} lists one; {"query":"…"} searches all.`,
          row(["category", "settings", "changed"]),
          ...result.categories.map((item) => row([item.category, item.settings, item.changed])),
          "Elsewhere:",
          ...result.elsewhere.map(([area, operations]) => row([area, operations])),
          `Not agent-writable: ${result.notAgentWritable}`,
        ].join("\n");
      return [
        `${result.settings.length} settings; default shown only when changed; settings.get for full text`,
        ...(result.settings.length ? [row(["key", "value", "default", "type"])] : []),
        ...result.settings.map((item) =>
          [item.key, valueCell(item.value), valueCell(item.default), item.type].join("\t"),
        ),
        ...(result.elsewhere.length
          ? ["Elsewhere:", ...result.elsewhere.map(([area, operations]) => row([area, operations]))]
          : []),
      ].join("\n");
    }
    default:
      return memoryResultText(command, value);
  }
}
