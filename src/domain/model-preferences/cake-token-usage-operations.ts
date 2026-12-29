import { Schema } from "effect";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import type { CakeOperationOptions } from "../../contracts/agent/cake-operation-options";
import {
  MissingTokenUsage,
  TokenCounts,
  TokenUsageDimension,
  TokenUsageKind,
  TokenUsagePeriod,
  type TokenUsageReport,
} from "../../contracts/models/token-usage";
import { type MessageCostSummary, messageCosts } from "../../utils/message-costs";
import {
  type TokenUsageBreakdownRow,
  tokenUsageBreakdown,
  type TokenUsageSum,
} from "../../utils/token-usage-breakdown";
import { toJsonValue } from "../../utils/to-json-value";

const Input = Schema.Struct({
  period: TokenUsagePeriod,
  by: Schema.optionalKey(
    Schema.Array(TokenUsageDimension).check(Schema.isMinLength(1), Schema.isUnique()),
  ),
  project: Schema.optionalKey(Schema.NonEmptyString),
  kind: Schema.optionalKey(TokenUsageKind),
  model: Schema.optionalKey(Schema.NonEmptyString),
});
const decodeInput = Schema.decodeUnknownSync(Input);

const Sum = Schema.Struct({
  sessions: Schema.Int,
  costUsd: Schema.optionalKey(Schema.Finite),
  tokens: TokenCounts,
  tokensWithoutPrice: Schema.optionalKey(Schema.Finite),
});
const Exception = Schema.Struct({ messages: Schema.Int, typicalCostUsd: Schema.Finite });
const MessageSummary = Schema.Struct({
  messages: Schema.Int,
  typicalCostUsd: Schema.Finite,
  averageCostUsd: Schema.Finite,
  oneInTenAboveUsd: Schema.Finite,
  typicalSteps: Schema.Finite,
});
const Messages = Schema.Struct({
  all: Schema.optionalKey(MessageSummary),
  byContext: Schema.Array(
    Schema.Struct({
      fromTokens: Schema.Int,
      toTokens: Schema.optionalKey(Schema.Int),
      ...MessageSummary.fields,
    }),
  ),
  averageCostParts: Schema.Array(
    Schema.Struct({
      part: Schema.Literals(["input", "cacheWrite", "cacheRead", "output", "other"]),
      costUsd: Schema.Finite,
      share: Schema.Finite,
    }),
  ),
  firstMessages: Schema.optionalKey(Exception),
  expiredCache: Schema.optionalKey(Exception),
  notIncluded: Schema.optionalKey(Schema.Array(Schema.String)),
});
const Output = Schema.Struct({
  since: Schema.String,
  until: Schema.String,
  total: Sum,
  rows: Schema.Array(
    Schema.Struct({
      project: Schema.optionalKey(Schema.String),
      projectPath: Schema.optionalKey(Schema.String),
      kind: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.String),
      ...Sum.fields,
      share: Schema.optionalKey(Schema.Finite),
    }),
  ),
  omittedRows: Schema.optionalKey(Schema.Int),
  messages: Messages,
  missing: Schema.Array(MissingTokenUsage),
});
const mostRows = 100;

const rounded = (value: number, digits: number) => Number(value.toFixed(digits));
const amounts = ({ sessions, costUsd, tokens, unpricedTokens }: TokenUsageSum) => ({
  sessions,
  ...(costUsd === undefined ? null : { costUsd: rounded(costUsd, 2) }),
  tokens,
  ...(unpricedTokens ? { tokensWithoutPrice: unpricedTokens } : null),
});

function describeMessages(
  cells: TokenUsageReport["cells"],
  withoutMessages: readonly string[],
): typeof Messages.Type {
  const { total, parts, ranges, first, expiredCache } = messageCosts(cells);
  const summary = (costs: MessageCostSummary) => ({
    messages: costs.messages,
    typicalCostUsd: rounded(costs.typicalUsd, 4),
    averageCostUsd: rounded(costs.averageUsd, 4),
    oneInTenAboveUsd: rounded(costs.highUsd, 4),
    typicalSteps: costs.typicalSteps,
  });
  const exception = ({ messages, typicalUsd }: MessageCostSummary) => ({
    messages,
    typicalCostUsd: rounded(typicalUsd, 4),
  });
  return {
    ...(total ? { all: summary(total) } : null),
    byContext: ranges.flatMap(({ from, to, costs }) =>
      costs
        ? [
            {
              fromTokens: from,
              ...(to === undefined ? null : { toTokens: to }),
              ...summary(costs),
            },
          ]
        : [],
    ),
    averageCostParts: parts
      .flatMap(({ part, average }) =>
        average && average.share >= 0.005
          ? [{ part, costUsd: rounded(average.costUsd, 4), share: rounded(average.share, 4) }]
          : [],
      )
      .toSorted((left, right) => right.share - left.share),
    ...(first ? { firstMessages: exception(first) } : null),
    ...(expiredCache ? { expiredCache: exception(expiredCache) } : null),
    ...(withoutMessages.length ? { notIncluded: withoutMessages } : null),
  };
}

function describe(report: TokenUsageReport, input: typeof Input.Type): typeof Output.Type {
  const { by = ["project"], kind, model } = input;
  const project = report.projects.find(
    ({ id, name }) => id === input.project || name === input.project,
  );
  const { total, rows, shown } = tokenUsageBreakdown(report.cells, by, {
    ...(input.project ? { project: project?.id ?? input.project } : null),
    ...(kind ? { kind } : null),
    ...(model ? { model } : null),
  });
  const named = ({ values }: TokenUsageBreakdownRow) => {
    const found = report.projects.find(({ id }) => id === values.project);
    return {
      ...(found ? { project: found.name } : null),
      ...(found?.id.startsWith("/") ? { projectPath: found.id } : null),
      ...(values.kind ? { kind: values.kind } : null),
      ...(values.model ? { model: values.model } : null),
    };
  };
  return {
    since: new Date(report.since).toISOString(),
    until: new Date(report.until).toISOString(),
    total: amounts(total),
    rows: rows.slice(0, mostRows).map((row) => ({
      ...named(row),
      ...amounts(row),
      ...(row.share === undefined ? null : { share: rounded(row.share, 4) }),
    })),
    ...(rows.length > mostRows ? { omittedRows: rows.length - mostRows } : null),
    messages: describeMessages(shown, report.withoutMessages),
    missing: report.missing,
  };
}

export function createTokenUsageOperations(
  read: NonNullable<CakeOperationOptions["tokenUsage"]>,
): CakeOperationDefinition[] {
  return [
    {
      command: "models.token-usage",
      topic: "models",
      summary:
        "Where the user's tokens went, by project, kind of chat and model, and what a message costs",
      inputSchema: Input,
      outputSchema: Output,
      examples: [
        { input: { period: "7-days" } },
        { input: { period: "30-days", by: ["kind", "model"], project: "shop" } },
      ],
      result:
        "{since, until, total, rows, messages, missing}: rows has one entry for each combination of by, most expensive first, with sessions, costUsd, share of the total cost (0 to 1) and tokens: input (new), cacheWrite, cacheRead and output. messages has what a message costs: all, byContext (one entry for each range of context size that has messages), averageCostParts, firstMessages and expiredCache.",
      guidance: [
        "by: project (default), kind or model, or several of them for a cross table. project (name or path), kind and model narrow it.",
        "costUsd is an estimate at public API prices, not what the user paid. Say so when you report it. tokensWithoutPrice counts tokens of models whose price is unknown; costUsd leaves them out.",
        "A message is everything from one prompt, by the user or another agent, until the next. A step is one model response. The context of the first step decides the range. typical is the median. messages follows project, kind and model, but not by. all and byContext leave out firstMessages, which start a session, and expiredCache, which had to save most of their context again after a break. notIncluded names integrations that don't report messages.",
        "missing names integrations whose sessions are not in the numbers, and why. Claude Code outside Cake and small background calls, such as titles, are never included.",
        "A kind is what the session was created as. today starts at midnight on the user's computer; the others end now.",
        "Read-only, without a model turn. It reads every saved session of the period, which can take a minute. The answer is then reused for two minutes, so ask for other breakdowns right away.",
      ],
      execute: async (input, { signal }) => {
        const request = decodeInput(input);
        return toJsonValue(describe(await read({ period: request.period }, signal), request));
      },
    },
  ];
}
