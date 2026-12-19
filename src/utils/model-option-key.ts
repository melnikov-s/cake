import type { ModelOption } from "../contracts/conversations/session-contract";

export function modelOptionKey(option: Pick<ModelOption, "provider" | "id">, integration?: string) {
  if (integration && integration !== "pi")
    return JSON.stringify([integration, option.provider, option.id]);
  return JSON.stringify([option.provider, option.id]);
}
