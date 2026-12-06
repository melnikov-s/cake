import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AssistantMessage, AssistantMessageEvent, UserMessage } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { ModelRuntime, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { Option, Schema } from "effect";
import type { InternalInput } from "../../../contracts/conversations/internal-input";
import { transcriptTitle } from "../../../utils/transcript-title";
import { isTopicHumanInput } from "./internal-input-projection";
import {
  taskAttributionDecisions,
  TOPIC_ONLY_INSTRUCTIONS,
  visibleTaskAttributionContent,
} from "./task-attribution-presentation";
import { textFromContent } from "./tool-projection";

const topicEntryType = "cake.transcript-topic/v1";
const decodeTopic = Schema.decodeUnknownOption(
  Schema.Struct({
    targetId: Schema.NonEmptyString,
    title: Schema.NullOr(Schema.NonEmptyString),
  }),
);

export function piTranscriptTopicTitles(entries: readonly SessionEntry[]) {
  const titles = new Map<string, string | null>();
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== topicEntryType) continue;
    const topic = decodeTopic(entry.data);
    if (Option.isNone(topic)) continue;
    const title = topic.value.title === null ? null : transcriptTitle(topic.value.title);
    if (title !== "") titles.set(topic.value.targetId, title);
  }
  return titles;
}

/** Map the original SDK stream on demand. Keep its lifetime, result, ordering and backpressure. */
class TopicReply extends AssistantMessageEventStream {
  private final?: Promise<AssistantMessage>;

  constructor(
    private readonly source: AssistantMessageEventStream,
    private readonly settle: (original: AssistantMessage, visible: AssistantMessage) => void,
  ) {
    super();
  }

  override result() {
    return (this.final ??= this.source.result().then((message) => {
      const visible = this.visible(
        message,
        message.stopReason === "error" || message.stopReason === "aborted",
      );
      this.settle(message, visible);
      return visible;
    }));
  }

  private visible(message: AssistantMessage, streaming: boolean): AssistantMessage {
    return { ...message, content: visibleTaskAttributionContent(message.content, streaming) };
  }

  override async *[Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
    const lengths = new Map<number, number>();
    for await (const event of this.source) {
      if (event.type === "done") yield { ...event, message: await this.result() };
      else if (event.type === "error") yield { ...event, error: await this.result() };
      else {
        const partial = this.visible(event.partial, true);
        if (event.type === "text_delta" || event.type === "text_end") {
          const block = partial.content[event.contentIndex];
          const text = block?.type === "text" ? block.text : "";
          const delta = text.slice(lengths.get(event.contentIndex) ?? 0);
          lengths.set(event.contentIndex, text.length);
          yield event.type === "text_delta"
            ? { ...event, partial, delta }
            : { ...event, partial, content: text };
        } else yield { ...event, partial };
      }
    }
  }
}

export function installPiTranscriptTopics(
  runtime: Pick<ModelRuntime, "streamSimple">,
  session: Pick<SessionManager, "getBranch" | "appendCustomEntry">,
  activeSignal: () => AbortSignal | undefined,
) {
  const pending = new Map<UserMessage, string>();
  const original = runtime.streamSimple.bind(runtime);
  // The runtime is local to this AgentSession. Intercept only its active agent loop,
  // not cache warming, branch summaries or compaction. Leave Pi's SDK stream function
  // intact (Pi uses its identity to preserve the SDK's auth path for summaries).
  runtime.streamSimple = (model, context, options) => {
    const signal = options?.signal;
    if (!pending.size || !signal || signal.aborted || signal !== activeSignal())
      return original(model, context, options);

    let before = context.messages.length;
    const matched = new Map<number, { message: UserMessage; targetId: string; turnId: string }>();
    // Bind to the original SDK entries, never to prompt text alone or a queued input.
    // Walk backward so even adjacent identical inputs can claim distinct request slots.
    for (const entry of session.getBranch().reverse()) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const message = entry.message;
      const turnId = pending.get(message);
      const index = context.messages.findLastIndex(
        (candidate, index) =>
          index < before &&
          candidate.role === "user" &&
          candidate.timestamp === message.timestamp &&
          isDeepStrictEqual(candidate.content, message.content),
      );
      if (index === -1) continue;
      before = index;
      if (turnId) matched.set(index, { message, targetId: entry.id, turnId });
      if (matched.size === pending.size) break;
    }
    if (!matched.size) return original(model, context, options);
    const messages = context.messages.map((message, index) => {
      const input = matched.get(index);
      if (!input || message.role !== "user") return message;
      const marker = `\n<cake-turn id="${input.turnId}"/>`;
      const content =
        typeof message.content === "string"
          ? message.content + marker
          : [...message.content, { type: "text" as const, text: marker }];
      return { ...message, content };
    });
    const first = messages[0];
    const instruction = `## Transcript topics\n${TOPIC_ONLY_INSTRUCTIONS}`;
    if (first?.role === "system") {
      messages[0] = {
        ...first,
        sections: { ...first.sections, "Cake transcript topics": instruction },
      };
    } else messages.unshift({ role: "system", content: instruction, timestamp: 0 });
    return new TopicReply(
      original(model, { ...context, messages }, options),
      (response, visible) => {
        if (
          signal.aborted ||
          signal !== activeSignal() ||
          response.stopReason === "error" ||
          response.stopReason === "aborted" ||
          response.stopReason === "length"
        )
          return;
        if (!visible.content.some((part) => part.type === "text" && part.text.trim())) return;
        const decisions = taskAttributionDecisions(response.content);
        for (const { message, targetId, turnId } of [...matched.values()].reverse()) {
          pending.delete(message);
          const candidates = decisions.get(turnId);
          const decision = candidates?.length === 1 ? candidates[0] : undefined;
          if (!decision) continue;
          // No task fields are ever persisted here, even if the model invents a to-do ID.
          const title = decision.newTopic ? transcriptTitle(decision.topicTitle ?? "") : null;
          if (title !== "") session.appendCustomEntry(topicEntryType, { targetId, title });
        }
      },
    );
  };
  return {
    consume(message: UserMessage, internal: InternalInput | undefined) {
      const text = textFromContent(message.content);
      if (isTopicHumanInput(text, internal)) pending.set(message, randomUUID());
    },
    settled() {
      pending.clear();
    },
  };
}
