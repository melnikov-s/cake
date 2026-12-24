import type { AssistantMessage, Model } from "@earendil-works/pi-ai";

export const fixtureModel: Model<"openai-completions"> = {
  id: "fixture",
  provider: "fixture",
  name: "Fixture",
  api: "openai-completions",
  baseUrl: "http://unused.invalid",
  reasoning: false,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 4_096,
};
export const fixtureAnswer = (
  text: string,
  content?: AssistantMessage["content"],
): AssistantMessage => ({
  role: "assistant",
  content: content ?? [{ type: "text", text }],
  api: fixtureModel.api,
  provider: fixtureModel.provider,
  model: fixtureModel.id,
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: content?.some((block) => block.type === "toolCall") ? "toolUse" : "stop",
  timestamp: 1,
});
