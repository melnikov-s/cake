import type { CakeChatMemoryStatus } from "../../../../src/contracts/cake-chats/memory-status";
import type { Client } from "../../../../src/renderer/client/Client";
import { toJsonValue } from "../../../../src/utils/to-json-value";

const level = () => ({ firstLevel: 0, merged: 0 });

export const memoryStatus = (
  overrides: Partial<CakeChatMemoryStatus> = {},
): CakeChatMemoryStatus => ({
  originals: { healthy: 0, degraded: 0, pending: 0, failed: 0, uncovered: 0 },
  nodes: {
    healthy: level(),
    degraded: { ...level(), dependent: 0, fixable: 0 },
    pending: level(),
    failed: level(),
  },
  failures: [],
  runs: [],
  omittedRuns: 0,
  head: {},
  paused: false,
  checkedAt: 1_700_000_000_000,
  ...overrides,
});

/** The Context dialog also reads memory health; route that read so outline mocks stay exact. */
export const routeMemoryStatus =
  (
    inspect: Client["sessionChats"]["inspect"],
    status: () => CakeChatMemoryStatus | Promise<CakeChatMemoryStatus> = () => memoryStatus(),
  ): Client["sessionChats"]["inspect"] =>
  async (input, options) =>
    input.kind === "memory-status" ? toJsonValue(await status()) : inspect(input, options);
