import { Schema } from "effect";
import { row } from "../agent/text-table";
import type { JsonValue } from "../serialization/json-contract";
import {
  MemoryAskResult,
  MemoryQueryResult,
  MemoryReadResult,
  MemorySearchResult,
  type MemoryAgentMessage,
  type MemoryMessage,
  type MemorySubject,
} from "./chat-memory-operations";

/**
 * What an agent reads instead of JSON, which would be several times as long. A line that starts at
 * the margin is Cake's own. What someone said is indented or stays on the line of its message, so
 * that no message can pretend to be another one.
 */

const subjectLine = ({ kind, id, title, state, lastDiscussed }: MemorySubject) =>
  [
    `${state ? `${state} to-do` : kind} ${id} ${JSON.stringify(title)}`,
    ...(lastDiscussed ? [`last discussed ${lastDiscussed}`] : []),
  ].join(", ");

type Sender = Pick<MemoryMessage | MemoryAgentMessage, "id" | "at" | "chat"> &
  (Pick<MemoryMessage, "role"> | Pick<MemoryAgentMessage, "role" | "from" | "to">) & {
    readonly repeats?: number;
  };
export function senderLine(message: Sender) {
  const other =
    message.role === "agent"
      ? message.from
        ? ` from ${JSON.stringify(message.from.title)}`
        : ` to ${JSON.stringify(message.to?.title ?? "")}`
      : "";
  return [
    `${message.id} ${message.role}${other}`,
    message.at,
    ...(message.chat ? [`in ${JSON.stringify(message.chat)}`] : []),
    ...(message.repeats ? [`${message.repeats} more like it`] : []),
  ].join(", ");
}

const quotedList = (values: readonly string[]) =>
  values.map((value) => JSON.stringify(value)).join(", ");

function searchText(result: MemorySearchResult) {
  const { searched, timeZone, required, excluded, subjects, more } = result;
  return [
    [
      `Searched ${JSON.stringify(searched)}, times in ${timeZone}`,
      ...(required ? [`required: ${quotedList(required)}`] : []),
      ...(excluded ? [`excluded: ${quotedList(excluded)}`] : []),
      ...(subjects.length ? [] : ["no matches"]),
    ].join("; "),
    ...subjects.flatMap(({ matches, ...subject }) => [
      subjectLine(subject),
      ...matches.map((match) => `  ${senderLine(match)}: ${match.excerpt}`),
    ]),
    ...(more ? ["There are more matches. Narrow the query or raise limit."] : []),
  ].join("\n");
}

export const indented = (text: string) => text.replace(/^/gm, "  ");

function messageLines(message: MemoryMessage | MemoryAgentMessage, alone: boolean) {
  const { turnId, ref, text, totalChars } = message;
  const agent = message.role === "agent" ? message : undefined;
  const attached = message.role === "agent" ? undefined : message.attached;
  const link = alone ? (agent?.from ?? agent?.to)?.link : undefined;
  return [
    [
      senderLine(message),
      ...(turnId ? [`turn ${turnId}`] : []),
      ...(link ? [`agent ${link}`] : []),
      ...(ref && (alone || agent?.missing) ? [`ref ${ref}`] : []),
      ...(alone && "sessionId" in message ? [`session ${message.sessionId ?? ""}`] : []),
      ...(agent?.missing ? [`missing: ${agent.missing}`] : []),
      ...(totalChars === undefined ? [] : [`cut, ${totalChars} characters in all`]),
    ].join(", "),
    ...(text ? [indented(text)] : []),
    ...(attached ? ["attached:", indented(attached)] : []),
    ...(agent?.answer
      ? [
          `your answer ${agent.answer.id}${agent.answer.totalChars === undefined ? "" : `, cut, ${agent.answer.totalChars} characters in all`}:`,
          indented(agent.answer.text),
        ]
      : []),
  ];
}

function readText({ subject, timeZone, messages, before, nextOffset }: MemoryReadResult) {
  return [
    `${subjectLine(subject)}; times in ${timeZone}`,
    ...messages.flatMap((message) => messageLines(message, messages.length === 1)),
    ...(before ? [`Older messages: before=${before}`] : []),
    ...(nextOffset === undefined ? [] : [`Continues: offset=${nextOffset}`]),
  ].join("\n");
}

function queryText({ searched, timeZone, columns, rows, notice }: MemoryQueryResult) {
  return [
    `${rows.length} rows from ${JSON.stringify(searched)}, times in ${timeZone}`,
    row(columns),
    ...rows.map(row),
    ...(notice ? [notice] : []),
  ].join("\n");
}

function askText(result: MemoryAskResult) {
  const { searched, timeZone, answer, changed, unsure, quotes, rejected, lookups, seconds } =
    result;
  return [
    `Answer from ${JSON.stringify(searched)}, times in ${timeZone}; ${lookups} lookups, ${seconds} s`,
    indented(answer),
    ...(changed ? ["What changed:", indented(changed)] : []),
    ...(unsure ? ["Not found or unsure:", indented(unsure)] : []),
    quotes.length ? "Exact quotes:" : "No quotes support this answer.",
    ...quotes.flatMap(({ subject, quote, ref, sessionId, ...message }, index) => [
      // Quotes from one message are next to each other.
      ...(quotes[index - 1]?.id === message.id
        ? []
        : [
            [
              senderLine(message),
              `under ${JSON.stringify(subject)}`,
              ...(ref ? [`ref ${ref}`] : []),
              ...(sessionId ? [`session ${sessionId}`] : []),
            ].join(", "),
          ]),
      indented(quote),
    ]),
    ...(rejected
      ? [`Quotes left out because they are not in the message that was named: ${rejected}`]
      : []),
  ].join("\n");
}

export function memoryResultText(command: string, value: JsonValue): string | undefined {
  switch (command) {
    case "memory.search":
      return searchText(Schema.decodeUnknownSync(MemorySearchResult)(value));
    case "memory.read":
      return readText(Schema.decodeUnknownSync(MemoryReadResult)(value));
    case "memory.ask":
      return askText(Schema.decodeUnknownSync(MemoryAskResult)(value));
    case "memory.query":
      return queryText(Schema.decodeUnknownSync(MemoryQueryResult)(value));
    default:
      return undefined;
  }
}
