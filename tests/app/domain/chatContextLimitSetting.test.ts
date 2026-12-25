import { expect, it } from "vitest";
import type { CakeOperationDefinition } from "../../../src/contracts/agent/cake-operation";
import { withChatContextLimit } from "../../../src/domain/cake-chats/cake-chat-context-limit-setting";

const saved = {
  ok: true,
  command: "settings.update",
  value: {
    key: "cakeChat.contextLimitTokens",
    value: 500_000,
    effective: { configuredLimitTokens: 500_000 },
  },
};
const update = (contextStatus: Parameters<typeof withChatContextLimit>[1]) => {
  const operation = { command: "settings.update", execute: async () => saved };
  const [wrapped] = withChatContextLimit(
    // SAFETY: only these two fields are read.
    [operation as unknown as CakeOperationDefinition],
    contextStatus,
  );
  return wrapped?.execute({}, {} as Parameters<CakeOperationDefinition["execute"]>[1]);
};

it("adds the chat's real limit where its model window is known", async () => {
  expect(await update(async () => ({ limit: 200_000 }))).toMatchObject({
    value: { effective: { thisChat: { limitTokens: 200_000, modelLimitTokens: 200_000 } } },
  });
});

it("still reports a saved limit where the window is unknown", async () => {
  const unavailable = () => {
    throw new Error("Unavailable");
  };
  expect(await update(unavailable)).toEqual(saved);
  expect(await update(async () => unavailable())).toEqual(saved);
});
