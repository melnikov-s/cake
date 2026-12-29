import { describe, expect, it } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import {
  ephemeralInstructionsPrompt,
  forFreshContext,
  inNewSource,
  needsFreshContext,
  withClosed,
  withSkill,
  withUntilCompaction,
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
    const closed = withClosed(twice, twice[0]!.id, "user");
    const again = skill("plain", closed);
    expect(again).toHaveLength(1);
    expect(needsFreshContext(again, "source")).toBe(false);
  });

  it("needs a fresh context for what the user closed, not for the agent's own", () => {
    const items = skill("release", skill("plain"));
    const id = idOf(items, "plain");
    expect(needsFreshContext(items, "source")).toBe(false);
    expect(needsFreshContext(withClosed(items, id, "agent"), "source")).toBe(false);
    expect(needsFreshContext(withClosed(items, id, "user"), "source")).toBe(true);
    expect(needsFreshContext(withUntilCompaction(items, id, true), "source")).toBe(false);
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
    expect(withClosed(waiting, waiting[0]!.id, "user")).toEqual([]);
  });

  it("refuses to change what is no longer active", () => {
    const items = skill("plain");
    const id = idOf(items, "plain");
    const closed = withClosed(items, id, "user");
    expect(() => withUntilCompaction(closed, id, true)).toThrow("no longer active");
    expect(() => withClosed(closed, id, "user")).toThrow("no longer active");
  });

  it("carries the active ones into a new session and names the others once", () => {
    const items = skill("release", skill("plain"));
    const closed = withClosed(items, idOf(items, "plain"), "user");
    const { carried, dropped } = forFreshContext(closed);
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

describe("what is kept only until the next compaction", () => {
  const both = skill("release", skill("excalidraw"));
  const marked = withUntilCompaction(both, idOf(both, "excalidraw"), true);
  const names = (items: Items) => items.map(({ name, text }) => name ?? text);

  it("ends with the next fresh context, which names it, while the others go on", () => {
    const { carried, dropped } = forFreshContext(marked);
    expect(names(carried)).toEqual(["release"]);
    const prompt = ephemeralInstructionsPrompt(carried, dropped);
    expect(prompt).toContain("These no longer apply: the skill excalidraw.");
    expect(prompt).not.toContain("Text of excalidraw");
    expect(names(inNewSource(marked, { carried, dropped }, "next"))).toEqual(["release"]);
  });

  it("goes on after all when it is undone or the skill runs again", () => {
    expect(withUntilCompaction(marked, idOf(marked, "excalidraw"), false)).toEqual(both);
    expect(skill("excalidraw", marked)).toEqual(both);
  });

  it("reaches the agent before it can end", () => {
    const waiting: Items = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        kind: "instruction",
        text: "Be brief",
        addedBy: "user",
        addedAt: now,
        untilCompaction: true,
      },
    ];
    const first = forFreshContext(waiting);
    expect(first).toEqual({ carried: waiting, dropped: [] });
    const received = inNewSource(waiting, first, "next");
    expect(names(forFreshContext(received).dropped)).toEqual(["Be brief"]);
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
