import { describe, expect, it } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import {
  ephemeralInstructionsPrompt,
  inNewSource,
  needsFreshContext,
  withClosed,
  withEnd,
  withSkill,
  type Items,
} from "../../../src/domain/cake-chats/ephemeralInstructionItems";
import { openedSkillFile } from "../../../src/domain/cake-chats/openedSkillFile";

const now = 1_000;
const skill = (name: string, items: Items = [], text = `Text of ${name}`) =>
  withSkill(items, { name, text, by: "user" }, "source", now);
const idOf = (items: Items, name: string) => items.find((item) => item.name === name)!.id;

describe("the skills and temporary instructions of a chat", () => {
  it("lists a skill once, with its newest text, and again after it was closed", () => {
    const twice = skill("plain", skill("plain"), "New text");
    expect(twice).toMatchObject([{ name: "plain", text: "New text" }]);
    const closed = withClosed(twice, twice[0]!.id, "user", now);
    const again = skill("plain", closed);
    expect(again).toHaveLength(1);
    expect(needsFreshContext(again, "source", now)).toBe(false);
  });

  it("needs a fresh context for what the user closed or what ended, not for the agent's own", () => {
    const items = skill("release", skill("plain"));
    const id = idOf(items, "plain");
    expect(needsFreshContext(items, "source", now)).toBe(false);
    expect(needsFreshContext(withClosed(items, id, "agent", now), "source", now)).toBe(false);
    expect(needsFreshContext(withClosed(items, id, "user", now), "source", now)).toBe(true);
    const timed = withEnd(items, id, now + 1, now);
    expect(needsFreshContext(timed, "source", now)).toBe(false);
    expect(needsFreshContext(timed, "source", now + 1)).toBe(true);
    expect(needsFreshContext(withEnd(timed, id, undefined, now), "source", now + 1)).toBe(false);
  });

  it("forgets at once what the agent never got", () => {
    const waiting: Items = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        kind: "instruction",
        text: "Be brief",
        addedBy: "user",
        addedAt: now,
      },
    ];
    expect(withClosed(waiting, waiting[0]!.id, "user", now)).toEqual([]);
  });

  it("refuses to change what is no longer active, and an end time in the past", () => {
    const items = skill("plain");
    const id = idOf(items, "plain");
    expect(() => withEnd(items, id, now, now)).toThrow("in the future");
    const closed = withClosed(items, id, "user", now);
    expect(() => withEnd(closed, id, now + 1, now)).toThrow("no longer active");
    expect(() => withClosed(closed, id, "user", now)).toThrow("no longer active");
  });

  it("carries the active ones into a new session and names the others once", () => {
    const items = skill("release", skill("plain"));
    const closed = withClosed(items, idOf(items, "plain"), "user", now);
    const carried = closed.filter(({ name }) => name === "release");
    const dropped = closed.filter(({ name }) => name === "plain");
    const prompt = ephemeralInstructionsPrompt(carried, dropped);
    expect(prompt).toContain("Text of release");
    expect(prompt).toContain("These no longer apply: the skill plain.");
    expect(prompt).not.toContain("Text of plain");
    expect(inNewSource(closed, { carried, dropped }, "next")).toMatchObject([
      { name: "release", sourceSessionId: "next" },
    ]);
    expect(ephemeralInstructionsPrompt([], [])).toBe("");
  });
});

describe("a skill that the agent opens itself", () => {
  const row = (part: object) =>
    ({ kind: "tool", id: "1", input: "", state: "success", ...part }) as UiPart;
  const bash = (input: string, state = "success") =>
    openedSkillFile(row({ name: "bash", input, state }), "/project");

  it("is found in a read and in a shell command that prints the file", () => {
    const read = row({ name: "read", filePath: "/skills/plain/SKILL.md" });
    expect(openedSkillFile(read, "/project")).toBe("/skills/plain/SKILL.md");
    expect(bash("cat .agents/skills/plain/SKILL.md")).toBe(
      "/project/.agents/skills/plain/SKILL.md",
    );
    expect(bash("sed -n '1,200p' /skills/plain/SKILL.md")).toBe("/skills/plain/SKILL.md");
  });

  it("is not a skill that was written, searched for or could not be read", () => {
    expect(bash("sed -i '' s/a/b/ /skills/plain/SKILL.md")).toBeUndefined();
    expect(bash("cat notes.md > /skills/plain/SKILL.md")).toBeUndefined();
    expect(bash("rg --files -g SKILL.md")).toBeUndefined();
    expect(bash("cat /skills/plain/SKILL.md", "error")).toBeUndefined();
    const other = row({ name: "read", filePath: "/skills/plain/README.md" });
    expect(openedSkillFile(other, "/project")).toBeUndefined();
  });
});
