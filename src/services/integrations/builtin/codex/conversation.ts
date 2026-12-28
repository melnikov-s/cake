import type {
  IntegrationMessage,
  IntegrationPart,
  IntegrationToolActivity,
  IntegrationUsage,
} from "../../../../integration-sdk";
import { unwrapCakeContext } from "../../input-context";
import { generatedImage, inlineImage } from "./images";
import type { Item, Usage } from "./protocol";

type Tool = Extract<IntegrationPart, { kind: "tool" }>;

export function usageOf(usage: Usage): IntegrationUsage {
  const { total, last, modelContextWindow: contextWindow } = usage;
  const cacheWrite = total.cacheWriteInputTokens ?? 0;
  const cacheRead = total.cachedInputTokens;
  const tokens = last.totalTokens;
  return {
    cost: 0,
    tokens: {
      input: Math.max(0, total.inputTokens - cacheRead - cacheWrite),
      cacheRead,
      cacheWrite,
      output: total.outputTokens,
      total: total.totalTokens,
    },
    ...(contextWindow
      ? { context: { contextWindow, tokens, percent: (100 * tokens) / contextWindow } }
      : null),
  };
}

function tool(
  id: string,
  item: Item,
  done: boolean,
  fields: Omit<IntegrationToolActivity, "state">,
  failed = false,
): Tool {
  return {
    kind: "tool",
    id,
    ...fields,
    state: !done
      ? "running"
      : failed || item.status === "failed" || item.status === "declined"
        ? "error"
        : item.status === "interrupted"
          ? "interrupted"
          : "success",
    ...(item.durationMs != null ? { durationMs: item.durationMs } : null),
    ...(item.startedAtMs != null ? { startedAt: item.startedAtMs } : null),
  };
}

function imageParts(
  item: Extract<Item, { type: "imageGeneration" }>,
  done: boolean,
): IntegrationPart[] {
  const { id, savedPath, revisedPrompt, failure } = item;
  const image = done ? generatedImage(item) : undefined;
  const limited = failure?.type === "usageLimitExceeded";
  const reason = limited
    ? "Codex reached the image generation limit."
    : failure || item.status !== "completed"
      ? "Codex couldn’t generate the image."
      : "Codex didn’t return a viewable image.";
  const reset = failure?.resetsAt;
  const detail =
    limited && reset ? `Resets ${new Date(reset * 1000).toLocaleString()}.` : savedPath;
  const failed = done && (!image || !!failure || item.status !== "completed");
  const row = tool(
    id,
    item,
    done,
    {
      name: "image_generation",
      input: revisedPrompt ?? "",
      ...(savedPath ? { filePath: savedPath } : null),
      ...(failed
        ? { output: reason }
        : image
          ? { outputContent: [{ type: "image" as const, ...image }] }
          : null),
    },
    failed,
  );
  return failed
    ? [
        row,
        {
          kind: "notice",
          id: id + ":failure",
          tone: "error",
          title: reason,
          ...(detail ? { detail } : null),
        },
      ]
    : [row];
}

function project(
  item: Item,
  done: boolean,
  turnId: string | undefined,
  tokens: number,
): IntegrationPart[] {
  const { id } = item;
  const status = done ? "complete" : "streaming";
  switch (item.type) {
    case "userMessage": {
      const raw = item.content.map((c) => c.text ?? "").join("");
      const { userText } = unwrapCakeContext(raw);
      const attachments: IntegrationPart[] = item.content.flatMap((c, i) => {
        const image = inlineImage(c.url);
        return image
          ? [
              {
                kind: "attachment" as const,
                id: id + ":image:" + i,
                attachmentKind: "image" as const,
                name: "Image",
                mediaType: image.mimeType,
                data: image.data,
              },
            ]
          : [];
      });
      return [
        ...attachments,
        {
          kind: "text",
          role: "user",
          text: userText,
          id,
          status: "complete",
          ...(turnId ? { turnId } : null),
        },
      ];
    }
    case "agentMessage":
    case "plan":
      return [{ kind: "text", role: "assistant", id, status, text: item.text }];
    // Only the summary intended for the user, never raw reasoning.
    case "reasoning":
      return [{ kind: "reasoning", id, status, text: item.summary.join("\n\n") }];
    case "commandExecution":
      return [
        tool(
          id,
          item,
          done,
          { name: "bash", input: item.command, output: item.aggregatedOutput ?? "" },
          !!item.exitCode,
        ),
      ];
    case "fileChange":
      return item.changes.map(({ path, diff }, i) =>
        tool(i ? id + ":" + i : id, item, done, {
          name: "edit",
          filePath: path,
          input: JSON.stringify({ path }),
          diff,
        }),
      );
    case "dynamicToolCall":
    case "mcpToolCall": {
      const content = item.contentItems ?? item.result?.content ?? [];
      const output =
        item.error?.message ??
        content
          .map((c) => c.text)
          .filter(Boolean)
          .join("\n");
      const images = content.flatMap((c) => {
        const image = inlineImage(
          c.imageUrl ?? (c.mimeType && c.data ? `data:${c.mimeType};base64,${c.data}` : undefined),
        );
        return image ? [{ type: "image" as const, ...image }] : [];
      });
      return [
        tool(
          id,
          item,
          done,
          {
            name: item.server ? `${item.server}.${item.tool}` : item.tool,
            input: JSON.stringify(item.arguments),
            output,
            ...(images.length
              ? { outputContent: [{ type: "text" as const, text: output }, ...images] }
              : null),
          },
          item.success === false || !!item.error,
        ),
      ];
    }
    case "imageGeneration":
      return imageParts(item, done);
    case "webSearch":
      return [tool(id, item, done, { name: "web_search", input: item.query ?? "" })];
    case "imageView":
      return [
        tool(id, item, done, {
          name: "read",
          filePath: item.path,
          input: JSON.stringify({ path: item.path }),
        }),
      ];
    case "contextCompaction":
      return done
        ? [
            {
              kind: "compaction",
              id,
              summary: "Codex compacted the conversation.",
              tokensBefore: tokens,
            },
          ]
        : [];
  }
}

/** One projection for notifications and saved thread items. Only turn/completed
 * can make the last assistant message an answer to the inputs in the turn. */
export class Conversation {
  readonly parts = new Map<string, IntegrationPart>();
  readonly #times = new Map<string, number>();
  readonly #unfinished = new Set<string>();
  #lastAnswer: string | undefined;
  usage?: IntegrationUsage;
  constructor(readonly show?: (part: IntegrationPart) => void) {}
  put(part: IntegrationPart) {
    this.parts.set(part.id, part);
    this.show?.(part);
  }
  item(item: Item, done: boolean, turnId?: string, markdown = false) {
    if (item.startedAtMs != null) this.#times.set(item.id, item.startedAtMs);
    if (item.type === "agentMessage" && item.phase !== "commentary") this.#lastAnswer = item.id;
    for (const part of project(item, done, turnId, this.usage?.context?.tokens ?? 0)) {
      if (done) this.#unfinished.delete(part.id);
      else this.#unfinished.add(part.id);
      this.put(markdown && part.kind === "text" ? { ...part, renderAs: "markdown" } : part);
    }
  }
  delta(method: string, id: string, text: string) {
    const part = this.parts.get(id);
    if (!part || !this.#unfinished.has(id)) return;
    if (
      (part.kind === "text" &&
        (method === "item/agentMessage/delta" || method === "item/plan/delta")) ||
      (part.kind === "reasoning" && method === "item/reasoning/summaryTextDelta")
    )
      this.put({ ...part, text: part.text + text });
    else if (
      part.kind === "tool" &&
      (method === "item/commandExecution/outputDelta" || method === "item/fileChange/outputDelta")
    )
      this.put({ ...part, output: (part.output ?? "") + text });
  }
  finish(turnIds: readonly string[], completed: boolean) {
    for (const id of this.#unfinished) {
      const part = this.parts.get(id);
      if (part?.kind === "tool") this.put({ ...part, state: "interrupted" });
      if (part?.kind === "text") this.put({ ...part, status: "error" });
      if (part?.kind === "reasoning") this.put({ ...part, status: "complete" });
    }
    this.#unfinished.clear();
    const last = this.#lastAnswer && this.parts.get(this.#lastAnswer);
    this.#lastAnswer = undefined;
    if (!last || last.kind !== "text") return;
    const turnId = turnIds.at(-1);
    this.put({
      ...last,
      status: completed ? "complete" : "error",
      ...(completed && turnId ? { turnId, responseToTurnIds: turnIds } : null),
    });
    return completed ? last.text : undefined;
  }
  snapshot(cursor?: string) {
    const parts = [...this.parts.values()];
    const end = cursor === undefined ? parts.length : parts.findIndex((p) => p.id === cursor);
    if (end < 0) throw new Error("That part of the Codex thread is unavailable.");
    const start = Math.max(0, end - 300);
    const first = parts[start];
    const messages: IntegrationMessage[] = [];
    if (!cursor)
      for (const part of parts) {
        if (part.kind !== "text") continue;
        const { role, id, text, turnId } = part;
        const timestamp = this.#times.get(id);
        messages.push({
          role,
          id,
          text,
          ...(turnId ? { turnId } : null),
          ...(timestamp ? { timestamp } : null),
        });
      }
    return {
      messages,
      parts: parts.slice(start, end),
      streaming: false,
      ...(start && first ? { cursor: first.id } : null),
      ...(this.usage ? { usage: this.usage } : null),
    };
  }
}
