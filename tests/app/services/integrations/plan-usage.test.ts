import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import antigravity from "../../../../src/services/integrations/builtin/antigravity/adapter";
import claude from "../../../../src/services/integrations/builtin/claude/adapter";
import { installFakeAgy } from "../../../helpers/fakeAgy";
import { installFakeClaude } from "../../../helpers/fakeClaude";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cake-plan-usage-"));
});
afterEach(() => {
  // A closed fake can still be writing its last line.
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

/** Recorded from Claude Code 2.1.358. */
const report = {
  session: { total_cost_usd: 0, model_usage: {} },
  rate_limits: {
    limits: [
      {
        kind: "session",
        group: "session",
        percent: 15,
        resets_at: "2026-12-27T03:10:00+00:00",
        scope: null,
        severity: "normal",
        is_active: false,
      },
      {
        kind: "weekly_all",
        group: "weekly",
        percent: 26,
        resets_at: "2026-12-30T09:00:00+00:00",
        scope: null,
        severity: "normal",
        is_active: true,
      },
      {
        kind: "weekly_scoped",
        group: "weekly",
        percent: 0,
        resets_at: null,
        scope: { model: { display_name: "Fable" }, surface: null },
        severity: "normal",
        is_active: false,
      },
    ],
    extra_usage: { is_enabled: false },
  },
};
const readClaude = (state: Parameters<typeof installFakeClaude>[1], signal?: AbortSignal) => {
  const fake = installFakeClaude(root, state);
  const usage = claude({ HOME: root, ...fake.env }).planUsage!({ signal });
  return { fake, usage };
};

describe("Claude plan usage", () => {
  it("reads the share used and the reset time of every limit from the structured report", async () => {
    const { fake, usage } = readClaude({ usageReport: report });
    expect(await usage).toEqual([
      { name: "Session", usedPercent: 15, resetsAt: "2026-12-27T03:10:00+00:00" },
      { name: "Week", usedPercent: 26, resetsAt: "2026-12-30T09:00:00+00:00" },
      { name: "Week", scope: "Fable", usedPercent: 0 },
    ]);
    await fake.ended();
    const log = fake.log();
    expect(log.filter(({ event }) => event === "start")).toHaveLength(1);
    // Only a message that a model answers gets this far.
    expect(log.some(({ event }) => event === "answering")).toBe(false);
    expect(log.find(({ event }) => event === "start")?.args).toContain("--no-session-persistence");
  });

  it("shows a limit that is new to Cake under Anthropic's own word for it", async () => {
    const [limit] = report.rate_limits.limits;
    const { usage } = readClaude({
      usageReport: { rate_limits: { limits: [{ ...limit!, kind: "monthly_all" }] } },
    });
    expect(await usage).toMatchObject([{ name: "Monthly all", usedPercent: 15 }]);
  });

  it.each([
    ["missing", undefined],
    ["without the plan's part", { session: {}, rate_limits: null }],
    ["without its rows", { session: {}, rate_limits: { limits: null } }],
    [
      "changed",
      { rate_limits: { limits: [{ kind: "session", utilization: 0.15, resets_at: null }] } },
    ],
  ])("is unavailable when the report is %s, whatever the text says", async (_, usageReport) => {
    const { fake, usage } = readClaude({ usageReport });
    await expect(usage).rejects.toThrow(/didn’t report plan usage/);
    await fake.ended();
  });

  it("sends nothing when /usage is a skill of the user's, which a model would answer", async () => {
    const { fake, usage } = readClaude({ usageReport: report, ownUsageSkill: true });
    await expect(usage).rejects.toThrow(/didn’t report plan usage/);
    expect(fake.log().some(({ event }) => event === "user")).toBe(false);
  });

  it("shows nothing for an API key, and asks nothing", async () => {
    const { fake, usage } = readClaude({
      usageReport: report,
      account: { apiKeySource: "ANTHROPIC_API_KEY", tokenSource: "none" },
    });
    expect(await usage).toBeUndefined();
    expect(fake.log().some(({ event }) => event === "user")).toBe(false);
  });

  it("ends Claude Code when nobody waits for the answer any more", async () => {
    const abort = new AbortController();
    const { fake, usage } = readClaude({ usageReport: report, usageAfter: 60_000 }, abort.signal);
    const ended = expect(usage).rejects.toThrow();
    await expect
      .poll(() => fake.log().some(({ event }) => event === "user"), { timeout: 10_000 })
      .toBe(true);
    abort.abort();
    await ended;
    await fake.ended();
  });
});

/** Recorded from Antigravity CLI 1.6.4, with some of it used. */
const usage = {
  status: "SUCCESS",
  response: "Gemini Models\tWeekly Limit Remaining\t100%",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.75,
              reset_time: "2027-01-02T23:43:52Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-27T04:43:52Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [{ name: "Monthly Limit Remaining", window: "monthly", remaining_fraction: 1 }],
        },
      ],
    },
  },
};
const readAgy = (state: Parameters<typeof installFakeAgy>[1], env: NodeJS.ProcessEnv = {}) => {
  const fake = installFakeAgy(root, state);
  const { GEMINI_HOME: _, ...rest } = fake.env;
  return { fake, usage: antigravity({ HOME: root, ...rest, ...env }).planUsage!() };
};

describe("Antigravity plan usage", () => {
  it("turns the share left into the share used", async () => {
    const read = readAgy({ usage }, { GEMINI_API_KEY: "key" });
    expect(await read.usage).toEqual([
      {
        name: "Week",
        scope: "Gemini Models",
        usedPercent: 25,
        resetsAt: "2027-01-02T23:43:52Z",
      },
      {
        name: "5 hours",
        scope: "Gemini Models",
        usedPercent: 100,
        resetsAt: "2026-12-27T04:43:52Z",
      },
      // A period that is new to Cake keeps Google's name. An untouched limit has no reset.
      { name: "Monthly Limit Remaining", scope: "Claude and GPT models", usedPercent: 0 },
    ]);
    expect(read.fake.log().filter(({ event }) => event === "start")).toMatchObject([
      { args: ["usage", "--json"], geminiApiKey: null, browser: "false" },
    ]);
  });

  it("needs 1.5.22, and doesn't run the command on an older version", async () => {
    const read = readAgy({ usage, version: "1.5.21" });
    await expect(read.usage).rejects.toThrow(/needs Antigravity CLI 1\.5\.22 or later/);
    expect(read.fake.log().some(({ event }) => event === "start")).toBe(false);
    const recent = readAgy({ usage, version: "1.5.22" });
    expect(await recent.usage).toHaveLength(3);
  });

  it("shows nothing with a GEMINI_HOME of the user's own, which the command ignores", async () => {
    const own = join(root, "another-home");
    mkdirSync(own);
    const read = readAgy({ usage }, { GEMINI_HOME: own });
    expect(await read.usage).toBeUndefined();
    expect(read.fake.log()).toEqual([]);
    expect(await readAgy({ usage }, { GEMINI_HOME: join(root, ".gemini/") }).usage).toHaveLength(3);
  });

  it("is unavailable when the command fails, without repeating what it printed", async () => {
    const read = readAgy({});
    await expect(read.usage).rejects.toThrow(
      "Antigravity didn’t report plan usage. Run agy usage in Terminal to see why.",
    );
  });

  it.each([
    ["changed", { ...usage, command: { data: { groups: [{ name: "Gemini", percent: 3 }] } } }],
    ["not a success", { ...usage, status: "ERROR" }],
    [
      "out of range",
      {
        ...usage,
        command: {
          data: { groups: [{ name: "G", buckets: [{ name: "Week", remaining_fraction: 75 }] }] },
        },
      },
    ],
  ])("is unavailable when the answer is %s", async (_, answer) => {
    await expect(readAgy({ usage: answer }).usage).rejects.toThrow(/didn’t report plan usage/);
  });
});
