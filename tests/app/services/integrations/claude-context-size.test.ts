import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { claudeHistory } from "../../../../src/services/integrations/builtin/claude/history";
import {
  sessionNotes,
  type Notes,
} from "../../../../src/services/integrations/builtin/claude/store";

const nativeRef = "20000000-0000-4000-8000-000000000001";
const binding = { sessionId: "cake-session", integrationId: "cake.claude", nativeRef };
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cake-claude-size-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

type Line = Readonly<Record<string, unknown>>;
let previous: string | null = null;
let count = 0;
const line = (type: string, minute: number, rest: Line): Line => {
  const uuid = `line-${(count += 1)}`;
  const parentUuid = previous;
  previous = uuid;
  return { type, uuid, parentUuid, timestamp: at(minute), ...rest };
};
const asked = (minute: number, content: unknown = "Go on") =>
  line("user", minute, { message: { role: "user", content } });
const usage = (tokens: number) => ({
  input_tokens: 1,
  output_tokens: 2,
  cache_read_input_tokens: tokens - 13,
  cache_creation_input_tokens: 10,
  cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 10 },
});
const replied = (minute: number, tokens: number, id = `reply-${minute}`, rest: Line = {}) =>
  line("assistant", minute, {
    message: {
      id,
      role: "assistant",
      model: "claude-opus",
      content: [{ type: "text", text: "Done" }],
      usage: usage(tokens),
    },
    ...rest,
  });

const save = async (lines: readonly Line[], notes?: Notes) => {
  const path = join(root, "claude", "projects", "-work", `${nativeRef}.jsonl`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, lines.map((item) => `${JSON.stringify(item)}\n`).join(""));
  if (notes) await sessionNotes(join(root, "data"), nativeRef).write(notes);
  return path;
};
const read = () =>
  claudeHistory({ CLAUDE_CONFIG_DIR: join(root, "claude") }, () => join(root, "data"))
    .contextMetadata!(binding, "/work");
const measured = (tokens: number | null, complete = true): Notes => ({
  usage: {
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    context: { tokens, contextWindow: 200_000, percent: null },
  },
  turn: { uuid: "turn", complete },
});
const cache = (minute: number, tokens: number) => ({
  lastModelActivityAt: at(minute),
  cacheObservation: {
    provider: "anthropic",
    observedAt: at(minute),
    readTokens: tokens - 13,
    writeTokens: 10,
    write1hTokens: 10,
  },
});

beforeEach(() => {
  previous = null;
  count = 0;
});

it("uses what Claude Code measured after the turn, with the cache of the latest reply", async () => {
  await save([asked(1), replied(2, 50_000)], measured(51_000));
  expect(await read()).toEqual({ estimatedTokens: 51_000, ...cache(2, 50_000) });
});

it("uses the latest request while a turn runs, also in the first one", async () => {
  const lines = [asked(1), replied(2, 50_000), asked(3), replied(4, 90_000)];
  await save(lines);
  expect(await read()).toEqual({ estimatedTokens: 90_000, ...cache(4, 90_000) });
  await save(lines, measured(51_000, false));
  expect((await read())?.estimatedTokens).toBe(90_000);
});

it("counts from the first block of the latest reply, and skips subagents and errors", async () => {
  const lines = [asked(1), replied(2, 50_000, "one"), replied(5, 50_000, "one")];
  const last = previous;
  lines.push(replied(6, 7_000, "agent", { isSidechain: true, parentUuid: null }));
  previous = last;
  lines.push(replied(7, 13, "error", { isApiErrorMessage: true }));
  await save(lines);
  expect(await read()).toEqual({ estimatedTokens: 50_000, ...cache(2, 50_000) });
});

it("follows the current branch rather than the last reply in the file", async () => {
  const lines = [asked(1), replied(2, 50_000)];
  const fork = previous;
  lines.push(asked(3), replied(4, 90_000));
  previous = fork;
  lines.push(asked(5));
  await save(lines);
  expect((await read())?.estimatedTokens).toBe(50_000);
});

it("does not report the size from before a compaction", async () => {
  const boundary = () => {
    const logicalParentUuid = previous;
    previous = null;
    return [
      line("system", 3, { subtype: "compact_boundary", logicalParentUuid }),
      line("user", 3, { isCompactSummary: true, message: { role: "user", content: "Summary" } }),
    ];
  };
  const lines = [asked(1), replied(2, 150_000), ...boundary()];
  await save(lines, measured(150_000, false));
  expect(await read()).toBeUndefined();
  // Measured after it.
  await save(lines, measured(20_000));
  expect(await read()).toEqual({ estimatedTokens: 20_000 });
  await save([...lines, asked(4), replied(5, 25_000)], measured(150_000, false));
  expect((await read())?.estimatedTokens).toBe(25_000);
});

it("has no size after a prune until the new one is measured", async () => {
  const lines = [
    asked(1),
    line("assistant", 2, {
      message: {
        id: "kept",
        role: "assistant",
        content: [{ type: "text", text: "Done" }],
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    }),
  ];
  await save(lines, measured(null));
  expect(await read()).toBeUndefined();
  await save(lines, measured(8_000));
  expect(await read()).toEqual({ estimatedTokens: 8_000, lastModelActivityAt: at(2) });
});

it("does not guess how long the cache lasts if the reply does not say", async () => {
  const { cache_creation: _, ...unsaid } = usage(50_000);
  await save([
    asked(1),
    line("assistant", 2, { message: { id: "one", role: "assistant", content: [], usage: unsaid } }),
  ]);
  expect((await read())?.cacheObservation).not.toHaveProperty("write1hTokens");
});

it("reads past a large last result, and not the whole of a long transcript", async () => {
  const start = asked(0);
  const filler = Array.from({ length: 200 }, (_, index) =>
    index % 2 ? replied(1, 20_000) : asked(1, "x".repeat(30_000)),
  );
  const large = [replied(2, 70_000), asked(3, "é".repeat(200_000))];
  const path = await save([start, ...filler, ...large]);
  // Damage at the start would make the whole conversation unreadable. This never gets there.
  const file = await open(path, "r+");
  await file.write("#", 0);
  await file.close();
  expect((await read())?.estimatedTokens).toBe(70_000);
});

it("knows nothing about a session without a message", async () => {
  expect(await read()).toBeUndefined();
});
