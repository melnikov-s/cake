import { join } from "node:path";
import type { TokenUsageRequest } from "../../../../integration-sdk";
import { type ClaudePrices, transcriptUsage } from "../../transcriptUsage";
import { configDirectory } from "./program";
import { sessionNotes } from "./store";

const fable = { input: 10, cacheRead: 0.25, output: 50 };
const fable52 = { input: 8, cacheRead: 0.2, output: 40, fast: true } as const;
const opus5 = { input: 5, cacheRead: 0.5, output: 25 };
const opus55 = { input: 4, cacheRead: 0.2, output: 20, fast: true } as const;
const opus4 = { input: 15, cacheRead: 1.5, output: 75 };
const sonnet4 = { input: 3, cacheRead: 0.3, output: 15 };
const sonnet55 = { input: 2, cacheRead: 0.1, output: 10 };
/**
 * Anthropic's public API prices on 27 December 2026. Claude Code saves tokens but no prices, so a
 * new model needs a line here. Until then the view says that its price is unknown.
 * https://platform.claude.com/docs/en/about-claude/pricing
 */
const prices: ClaudePrices = {
  models: {
    "claude-fable-5-2": fable52,
    "claude-mythos-5-2": fable52,
    "claude-fable-5-1": fable,
    "claude-mythos-5-1": fable,
    "claude-fable-5": { ...fable, cacheRead: 1 },
    "claude-mythos-5": { ...fable, cacheRead: 1 },
    "claude-opus-5-6": opus55,
    "claude-opus-5-5": opus55,
    "claude-opus-5": { ...opus5, fast: true },
    "claude-opus-4-8": opus5,
    "claude-opus-4-7": opus5,
    "claude-opus-4-6": opus5,
    "claude-opus-4-5": opus5,
    "claude-opus-4-1": opus4,
    "claude-opus-4": opus4,
    "claude-sonnet-5-6": sonnet55,
    "claude-sonnet-5-5": sonnet55,
    "claude-sonnet-5": { ...sonnet55, cacheRead: 0.2 },
    "claude-sonnet-4-6": sonnet4,
    "claude-sonnet-4-5": sonnet4,
    "claude-sonnet-4": sonnet4,
    "claude-haiku-5-5": {
      input: 0.1,
      cacheRead: 0.01,
      output: 0.5,
      long: { above: 100_000, input: 0.5, cacheRead: 0.05, output: 2.5 },
    },
    "claude-haiku-4-5": { input: 1, cacheRead: 0.1, output: 5 },
  },
  shortWrite: 1.25,
  longWrite: 2,
  fast: 2,
  usOnly: 1.1,
  webSearch: 0.01,
};

/** Adds up Claude Code's own transcripts, for the sessions that Cake has. */
export async function claudeTokenUsage(
  env: NodeJS.ProcessEnv,
  dataDir: string | undefined,
  { since, until, sessions, signal }: TokenUsageRequest,
) {
  const cakeSessions = new Map(sessions.map(({ nativeRef, sessionId }) => [nativeRef, sessionId]));
  // A session goes on in a copy when Cake takes tool activity out of its context.
  for (const { nativeRef, sessionId } of sessions) {
    let current: string | undefined = nativeRef;
    while (current) {
      signal.throwIfAborted();
      const earlier: string | undefined = (await sessionNotes(dataDir, current).read()).prunedFrom
        ?.sessionId;
      if (!earlier || cakeSessions.has(earlier)) break;
      cakeSessions.set(earlier, sessionId);
      current = earlier;
    }
  }
  return transcriptUsage(
    {
      format: "claude",
      root: join(configDirectory(env), "projects"),
      sessions: Object.fromEntries(cakeSessions),
      prices,
      since,
      until,
    },
    signal,
  );
}
