import type { Message } from "@earendil-works/pi-durable-ai";
import {
  getCurrentSystemPrompt,
  getCurrentTools,
} from "@earendil-works/pi-durable-ai/utils/transcript";
import type {
  ContextInspection,
  ContextInspectionNode,
} from "../../contracts/conversations/context-inspection";
import { contextMessage, contextSources } from "../pi/runtime/context-outline";
import { withoutDurableInputPresentation } from "./durable-input-presentation";

/** Read the committed active context without a provider request or a topic-index pass. */
export function durableContextInspection(
  messages: readonly Message[],
  cwd: string,
  handoff: Message | undefined,
  topicDeltas: ReadonlySet<Message>,
): ContextInspection {
  const sources = contextSources(getCurrentSystemPrompt(messages), getCurrentTools(messages), cwd);
  const originals: ContextInspectionNode[] = [];
  let handoffRead = false;
  for (const [index, raw] of messages.entries()) {
    if (raw.role === "system") continue;
    if (topicDeltas.has(raw) && raw.role === "user" && typeof raw.content === "string") {
      sources.push({ id: `topics-${index}`, title: "Topic recall", text: raw.content });
      continue;
    }
    const message = withoutDurableInputPresentation(raw);
    const remembered =
      !handoffRead &&
      handoff &&
      raw.timestamp === handoff.timestamp &&
      raw.content === handoff.content &&
      message.role === "user" &&
      typeof message.content === "string"
        ? message.content.match(
            /^(?:<chat>\n[\s\S]*?\n<\/chat>\n\n)?(<current-time>Backend clock \(UTC\):[^<]*<\/current-time>)(?:\n\n(<legacy-project-recall>[^<]*<\/legacy-project-recall>))?(?:\n\n(<project-topic-recall>[^<]*<\/project-topic-recall>))?(?:\n\n(<compacted-reply>[^<]*<\/compacted-reply>))?$/,
          )
        : null;
    if (remembered) {
      handoffRead = true;
      sources.push({ id: `clock-${index}`, title: "Clock", text: remembered[1]! });
      if (remembered[2])
        sources.push({ id: `legacy-${index}`, title: "Legacy recall leads", text: remembered[2] });
      if (remembered[3])
        sources.push({ id: `topics-${index}`, title: "Topic recall", text: remembered[3] });
      if (remembered[4])
        sources.push({ id: `reply-${index}`, title: "Compacted reply", text: remembered[4] });
    } else {
      originals.push(contextMessage(`message-${index}`, message.role, message.content));
    }
  }
  if (originals.length) sources.push({ id: "messages", title: "Messages", children: originals });
  return { sources };
}
