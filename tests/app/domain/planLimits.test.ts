import { expect, it } from "vitest";
import {
  applyPlanReport,
  codexReport,
  planAvailability,
  sessionRefusal,
  codexTurnReport,
  turnRefused,
  type PlanOutage,
  type PlanReport,
} from "../../../src/contracts/triggers/plan-limits";
import { planLimitNotice } from "../../../src/services/integrations/builtin/claude/plan-usage";

const minute = 60_000;
const hour = 60 * minute;
const start = Date.parse("2030-01-01T12:00:00.000Z");
const at = (offset: number) => new Date(start + offset).toISOString();
const refusal = (limitId: string, resetsAt?: number, scope?: string): PlanReport => ({
  planId: "claude",
  refused: true,
  limitId,
  ...(resetsAt === undefined ? null : { resetsAt: at(resetsAt) }),
  ...(scope ? { scope } : null),
});
const answer = (modelId?: string): PlanReport => ({
  planId: "claude",
  refused: false,
  ...(modelId ? { modelId } : null),
});
/** What is known after these answers of the provider, each at its own time. */
const after = (...reports: readonly (readonly [number, PlanReport])[]) => {
  let ids = 0;
  return reports.reduce<PlanOutage | undefined>(
    (outage, [offset, report]) =>
      applyPlanReport(outage, report, start + offset, () => `outage-${(ids += 1)}`),
    undefined,
  );
};
const out = (outage: PlanOutage | undefined, offset: number, modelId?: string) =>
  planAvailability(outage, start + offset, modelId);

it("is back only after the last of several limits", () => {
  const outage = after(
    [0, refusal("five_hour", 2 * hour)],
    [minute, refusal("seven_day", 50 * hour)],
  );
  expect(out(outage, 3 * hour)).toMatchObject({ out: true, until: at(50 * hour + 30_000) });
  expect(out(outage, 51 * hour)).toEqual({ out: false });
  expect(outage?.id).toBe("outage-1");
});

it("tries again after 2, 5 and 15 minutes when it is refused after the reset", () => {
  const reset = hour;
  const reports: [number, PlanReport][] = [[0, refusal("five_hour", reset)]];
  let now = reset + minute;
  for (const delay of [2, 5, 15]) {
    reports.push([now, refusal("five_hour", reset)]);
    const outage = after(...reports);
    expect(outage?.id).toBe("outage-1");
    expect(out(outage, now)).toEqual({
      out: true,
      refused: true,
      until: at(now + delay * minute),
    });
    now += delay * minute;
    expect(out(outage, now)).toEqual({ out: false });
  }
  reports.push([now, refusal("five_hour", reset)]);
  expect(out(after(...reports), now + 100 * hour)).toEqual({ out: true, refused: true });
  expect(out(after(...reports, [now + hour, answer()]), now + hour)).toEqual({ out: false });
});

it("counts one event per limit window", () => {
  const first = [
    [0, refusal("five_hour", hour)],
    [minute, refusal("five_hour", hour)],
  ] as const;
  expect(after(...first)?.id).toBe("outage-1");
  expect(after(...first, [2 * hour, refusal("five_hour", 6 * hour)])?.id).toBe("outage-2");
});

it("does not take a late reply for the end of a limit", () => {
  const limited = [0, refusal("five_hour", hour)] as const;
  expect(out(after(limited, [30_000, answer()]), minute)).toMatchObject({ out: true });
  // The user bought more, for example.
  expect(out(after(limited, [10 * minute, answer()]), 11 * minute)).toEqual({ out: false });
});

it("keeps a limit on one model away from the others", () => {
  const outage = after([0, refusal("seven_day_opus", 50 * hour, "opus")]);
  expect(out(outage, minute, "claude-opus-5-6")).toMatchObject({ out: true });
  expect(out(outage, minute, "default")).toMatchObject({ out: true });
  expect(out(outage, minute, "claude-sonnet-5")).toEqual({ out: false });
  expect(
    out(
      after([0, refusal("seven_day_opus", 50 * hour, "opus")], [hour, answer("sonnet")]),
      hour,
      "opus",
    ),
  ).toMatchObject({ out: true });
});

it("remembers which turns were refused, also past the next limit", () => {
  const ended = (refusedTurnId: string): PlanReport => ({ planId: "cake.claude", refusedTurnId });
  expect(after([0, ended("early")])).toBeUndefined();
  const outage = after(
    [minute, refusal("five_hour", hour)],
    [minute, ended("a")],
    [2 * hour, answer()],
    [3 * hour, refusal("five_hour", 5 * hour)],
  );
  expect(turnRefused(outage, "a")).toBe(true);
  expect(turnRefused(outage, "b")).toBe(false);
});

it("remembers the last refusal of each session, with the reset that applied to it", () => {
  const ended = (sessionId: string, modelId?: string): PlanReport => ({
    planId: "claude",
    refusedSession: { sessionId, ...(modelId ? { modelId } : null) },
  });
  const outage = after(
    [0, refusal("five_hour", hour)],
    [0, refusal("seven_day_opus", 50 * hour, "opus")],
    [1, ended("a", "claude-sonnet-5")],
    [2, ended("b", "claude-opus-5-6")],
    [2 * hour, answer("claude-sonnet-5")],
    [60 * hour, answer()],
    [61 * hour, refusal("five_hour", 63 * hour)],
    [61 * hour, ended("b")],
  );
  const refused = (sessionId: string) => sessionRefusal(outage ? [outage] : [], sessionId);
  expect(refused("a")).toMatchObject({ planId: "claude", at: at(1), resetsAt: at(hour) });
  expect(refused("b")).toMatchObject({ at: at(61 * hour), resetsAt: at(63 * hour) });
  expect(outage?.refusedSessions).toHaveLength(2);
  expect(outage?.refusedTurnIds).toBeUndefined();
  expect(refused("c")).toBeUndefined();
});

it("tells a refused ChatGPT turn from one that another error ended or a retry saved", () => {
  const errorMessage = "You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.";
  const ended = (stopReason: string, message: string) =>
    codexTurnReport("a", { stopReason, errorMessage: message }, start);
  expect(ended("error", errorMessage)).toEqual({ planId: "openai-codex", refusedTurnId: "a" });
  expect(ended("error", "Connection lost")).toBeUndefined();
  expect(ended("stop", errorMessage)).toBeUndefined();
});

it("reads ChatGPT's limit from Pi's error, and nothing from other errors", () => {
  const failed = (errorMessage: string, provider = "openai-codex") =>
    codexReport({ provider, model: "gpt-5.6", stopReason: "error", errorMessage }, start);
  expect(
    failed("You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min."),
  ).toEqual({
    planId: "openai-codex",
    refused: true,
    limitId: "usage",
    resetsAt: at(43 * minute),
  });
  expect(failed("usage_limit_reached")).toMatchObject({ refused: true });
  expect(failed("Connection lost")).toBeUndefined();
  expect(failed("You have hit your ChatGPT usage limit", "openai")).toBeUndefined();
  expect(
    codexReport({ provider: "openai-codex", model: "gpt-5.6", stopReason: "stop" }, start),
  ).toEqual({ planId: "openai-codex", refused: false, modelId: "gpt-5.6" });
});

it("reads Claude's limit, but not one of a model outside the plan or of extra usage", () => {
  const resetsAt = (start + hour) / 1_000;
  expect(
    planLimitNotice({ status: "rejected", rateLimitType: "seven_day_opus", resetsAt }),
  ).toEqual({
    type: "plan-limit",
    reached: true,
    limitId: "seven_day_opus",
    scope: "opus",
    resetsAt: at(hour),
  });
  expect(planLimitNotice({ status: "allowed_warning", rateLimitType: "five_hour" })).toEqual({
    type: "plan-limit",
    reached: false,
  });
  expect(
    planLimitNotice({ status: "rejected", rateLimitType: "five_hour", isUsingOverage: true }),
  ).toBeUndefined();
  expect(planLimitNotice({ status: "rejected", errorCode: "credits_required" })).toBeUndefined();
});
