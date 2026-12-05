import type { Model } from "@earendil-works/pi-ai";
import { retiredModelName } from "../../../contracts/model-presets/retired-model";

/** Pi requires an explicit model to suppress its default-model restoration. This
 * placeholder preserves the saved identity; its API is intentionally unregistered. */
export function retiredSessionModel(id: string): Model<"cake-retired-model"> {
  return {
    id,
    provider: "antigravity",
    name: retiredModelName,
    api: "cake-retired-model",
    baseUrl: "",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 0,
    maxTokens: 0,
  };
}
