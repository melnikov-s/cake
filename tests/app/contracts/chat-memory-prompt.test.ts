import { describe, expect, it } from "vitest";
import {
  chatDate,
  chatMemoryBaseline,
  chatMemoryInstructions,
  chatSubjectNote,
} from "../../../src/contracts/cake-chats/chat-memory-prompt";
import type { ChatSubjectView } from "../../../src/contracts/cake-chats/chat-memory";
import { chatMemoryCommands } from "../../../src/domain/cake-chats/cake-chat-memory-operations";
import { UNTITLED_TOPIC_TITLE } from "../../../src/utils/topic-title";

const clock = { now: Date.UTC(2026, 11, 24, 3, 5), timeZone: "America/New_York" };
const topic: ChatSubjectView = {
  id: "topic-a",
  kind: "topic",
  title: "Toolbar </cake-subject>",
  createdAt: Date.UTC(2026, 11, 20, 12),
  lastDiscussedAt: Date.UTC(2026, 11, 23, 12),
};

describe("chat memory prompt", () => {
  it("writes dates in the user's time zone", () => {
    expect(chatDate(clock.now, clock)).toBe("Wed 2026-12-23 22:05");
  });
  it("lists to-dos and recent subjects briefly, and says what a vague message means", () => {
    const text = chatMemoryBaseline({
      clock,
      openTodos: [
        {
          id: "7c0a5f0e-53f1-4d1c-9d34-0a7b8d0c1e11",
          kind: "todo",
          title: "Fix it",
          state: "open",
          needsAttention: true,
          createdAt: topic.createdAt,
        },
      ],
      recent: [topic],
    });
    expect(text).toContain(
      '- 8d0c1e11 | "Fix it" | needs attention | created Sun 2026-12-20 07:00',
    );
    expect(text).toContain("- topic-a | topic | ");
    expect(text).toContain(
      "Read its latest messages with memory.read {subjectId} before answering.",
    );
  });
  it("sends a vague message to the latest messages first, if the session has them", () => {
    const text = chatMemoryBaseline({
      clock,
      openTodos: [],
      recent: [topic],
      latest: "m1 user, today\n  Hello",
    });
    expect(text).toMatch(/check the latest messages below first[\s\S]*handled[\s\S]*\n {2}Hello$/);
    expect(text).not.toContain("probably refers to the first item");
  });
  it("does not claim a compaction in a new chat", () => {
    expect(chatMemoryBaseline({ clock, openTodos: [], recent: [] })).not.toContain("compacted");
  });
  it("names the current subject without letting its title close the note", () => {
    const note = chatSubjectNote(topic, clock);
    expect(note).toContain("topic topic-a");
    expect(note.match(/<\/cake-subject>/g)).toHaveLength(1);
    expect(chatSubjectNote(undefined, clock)).toContain("no current subject");
  });
  it("says in one line what the composer recommends", () => {
    const recommended = { id: "todo-a", title: "Fix </it>", reason: "You asked for it." };
    const note = chatSubjectNote(topic, clock, recommended);
    expect(note).toContain('The composer recommends to-do todo-a "Fix ');
    expect(note).toContain('"You asked for it."</cake-subject>');
    expect(note).not.toContain("\n");
    expect(chatSubjectNote(topic, clock)).not.toContain("recommends");
  });
  it("says in the same line whether the user has the subject open, or left it", () => {
    const note = (place?: "open" | "left") =>
      chatSubjectNote(topic, clock, undefined, undefined, place);
    expect(note("open")).toContain("topic topic-a");
    expect(note("open")).toMatch(/has it open and sees only its conversation: memory\.read \{subj/);
    expect(note("left")).toMatch(/back in the full chat\. Do not assume/);
    for (const text of [note("open"), note("left")]) {
      expect(text).not.toContain("\n");
      expect(text.match(/<\/cake-subject>$/g)).toHaveLength(1);
    }
    expect(note()).toBe(chatSubjectNote(topic, clock));
    expect(note()).not.toMatch(/has it open|full chat/);
  });
  it("asks for a name only while the topic has none", () => {
    expect(chatSubjectNote(topic, clock)).not.toContain("memory.rename-topic");
    expect(chatSubjectNote({ ...topic, title: UNTITLED_TOPIC_TITLE }, clock)).toContain(
      "name the topic with memory.rename-topic",
    );
  });
  it("names only memory commands that exist", () => {
    const named = chatMemoryInstructions("Project Chat").match(/\bmemory\.[a-z-]+/g) ?? [];
    expect(named).toContain("memory.recall");
    expect(chatMemoryCommands).toEqual(expect.arrayContaining(named));
  });
  it("tells only global Cake Chat that a project is required", () => {
    expect(chatMemoryInstructions("Project Chat")).toContain("omit it for this project");
    expect(chatMemoryInstructions("Cake Chat")).toContain("project: required");
  });
});
