import { describe, expect, it } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import {
  groupTranscriptParts,
  groupUserMessageContent,
  sameTranscriptItem,
  transcriptItemKeys,
  transcriptItemParts,
} from "../../../src/renderer/components/chat-transcript-items";

function tool(id: string, origin?: "compacted"): UiPart {
  return { id, kind: "tool", name: "read", input: id, state: "success", origin };
}

describe("groupTranscriptParts", () => {
  it("keeps a verified Tutor citation next to adjacent prose, without crossing lesson or activity boundaries", () => {
    const reference: UiPart = {
      kind: "context",
      id: "reference",
      title: "p. 2",
      text: "",
      tutorCitation: { bookId: "fixture", physicalPage: 4, printedPage: "2" },
    };
    const prose: UiPart = {
      kind: "text",
      id: "prose",
      role: "assistant",
      text: "The denominator counts the parts.",
      status: "complete",
    };
    const input = [reference, prose];
    const [row] = groupTranscriptParts(input);
    expect(row).toEqual({ ...prose, tutorCitations: [reference] });
    expect(transcriptItemParts(row!)).toEqual([row, reference]);
    expect(sameTranscriptItem(row!, groupTranscriptParts(input)[0]!)).toBe(true);
    expect(input).toEqual([reference, prose]);
    const newLesson: UiPart = {
      kind: "context",
      id: "lesson",
      title: "Next lesson",
      text: "",
      tutorBookContext: true,
    };
    for (const boundary of [
      newLesson,
      tool("work"),
      { ...prose, id: "new-turn", role: "user" as const },
    ]) {
      const separated = groupTranscriptParts([reference, boundary, prose]);
      expect(separated[0]).toMatchObject({
        kind: "context-group",
        parts: expect.arrayContaining([reference]),
      });
      expect(separated.at(-1)).toBe(prose);
    }
  });

  it("suppresses only blank ordinary assistant text, not unknown markup or source cards", () => {
    const text = (id: string, value: string): Extract<UiPart, { kind: "text" }> => ({
      id,
      kind: "text",
      role: "assistant",
      text: value,
      status: "complete",
    });
    const blank = text("blank", " \n ");
    const attachment: UiPart = {
      id: "user-file",
      kind: "attachment",
      attachmentKind: "file",
      name: "notes.txt",
      mediaType: "text/plain",
    };
    const parts: UiPart[] = [
      blank,
      { ...blank, id: "inherited", originalHistory: true },
      text("unknown-html", "<unknown>content</unknown>"),
      text("unknown-metadata", "<cake-other>{}</cake-other>"),
      {
        ...blank,
        id: "source-card",
        agentSource: { href: "cake://session/source", title: "Source" },
      },
      // Blank human text survives this filter; it renders as the header of its attachment.
      { ...blank, id: "user-anchor", role: "user" },
      attachment,
    ];
    expect(groupTranscriptParts(parts)).toEqual([
      ...parts.slice(2, 5),
      { ...parts[5]!, userContent: [attachment] },
    ]);
    expect(parts).toHaveLength(7);
  });

  it("presents attached content before the user body in attachment order without mutating history", () => {
    const user: UiPart = {
      id: "user",
      kind: "text",
      role: "user",
      text: "Read these attachments",
      status: "complete",
    };
    const attachments: UiPart[] = [
      ...(["file", "image", "source", "browser"] as const).map((attachmentKind) => ({
        id: attachmentKind,
        kind: "attachment" as const,
        attachmentKind,
        name: attachmentKind,
        mediaType: "text/plain",
      })),
      { id: "annotation", kind: "annotation", annotations: [] },
    ];
    const assistant: UiPart = { ...user, id: "assistant", role: "assistant", text: "Answer" };
    const assistantImage: UiPart = { ...attachments[1]!, id: "assistant-image" };
    const input = [user, ...attachments, assistant, assistantImage];
    const result = groupTranscriptParts(input);
    expect(result).toEqual([{ ...user, userContent: attachments }, assistant, assistantImage]);
    expect(input).toEqual([user, ...attachments, assistant, assistantImage]);
    expect(result[1]).toBe(assistant);
    expect(result[2]).toBe(assistantImage);
    if (result[0]?.kind === "text")
      result[0].userContent?.forEach((part, index) => expect(part).toBe(attachments[index]));
  });

  it("orders attachments before annotations even when annotation parts arrived first", () => {
    const user: UiPart = { id: "user", kind: "text", role: "user", text: "", status: "complete" };
    const annotation: UiPart = { id: "annotation", kind: "annotation", annotations: [] };
    const attachment: UiPart = {
      id: "file",
      kind: "attachment",
      attachmentKind: "file",
      name: "notes",
      mediaType: "text/plain",
    };
    expect(groupUserMessageContent([user, annotation, attachment])).toEqual([
      { ...user, userContent: [attachment, annotation] },
    ]);
  });

  it("keeps attachment-free messages in their original order", () => {
    const parts: UiPart[] = [
      { id: "first", kind: "text", role: "user", text: "Question", status: "complete" },
      { id: "second", kind: "text", role: "assistant", text: "Answer", status: "complete" },
      { id: "third", kind: "text", role: "user", text: "Follow-up", status: "complete" },
    ];
    expect(groupTranscriptParts(parts)).toEqual(parts);
  });

  it("keeps incremental historical groups at their append positions rather than sorting by original time", () => {
    const source = {
      groupId: "first-merge",
      threadId: "thread",
      title: "Side chat",
      sourceSessionId: "side",
      sourceEntryId: "old-message",
      sourceTimestamp: 1,
      importedAt: 100,
    };
    const imported: UiPart = {
      id: "imported",
      kind: "text",
      role: "user",
      text: "Old question",
      status: "complete",
      sideChatImport: source,
    };
    const attachment: UiPart = {
      id: "file",
      kind: "attachment",
      attachmentKind: "file",
      name: "notes.txt",
      mediaType: "text/plain",
      sideChatImport: source,
    };
    const between: UiPart = {
      id: "between",
      kind: "text",
      role: "assistant",
      text: "A newer main answer",
      status: "complete",
    };
    const incremental: UiPart = {
      ...imported,
      id: "incremental",
      sideChatImport: {
        ...source,
        groupId: "second-merge",
        sourceEntryId: "next-message",
        sourceTimestamp: 2,
        importedAt: 200,
      },
    };
    expect(
      groupTranscriptParts([tool("before"), imported, attachment, between, incremental]),
    ).toMatchObject([
      { kind: "activity-group", parts: [{ id: "before" }] },
      { kind: "side-chat-import", parts: [{ ...imported, userContent: [attachment] }] },
      between,
      { kind: "side-chat-import", parts: [incremental] },
    ]);
  });
  it("anchors synthetic baselines above paged history and reconstructed parts on every chat surface", () => {
    const earlier: UiPart = {
      id: "entry-earlier-text",
      kind: "text",
      role: "user",
      text: "Earlier",
      status: "complete",
    };
    const baseline: UiPart = {
      id: "runtime-system-prompt-system",
      kind: "context",
      title: "System",
      text: "Current rules",
    };
    const change: UiPart = {
      id: "entry-changed-system-prompt-system",
      kind: "context",
      title: "System",
      text: "Changed rules",
    };
    const liveChange: UiPart = {
      id: "live-context-2-system-prompt-system",
      kind: "context",
      title: "System",
      text: "Live rules",
    };
    const input = [earlier, tool("old-work"), baseline, change, tool("new-work"), liveChange];
    expect(groupTranscriptParts(input)).toMatchObject([
      { kind: "context-group", parts: [baseline] },
      earlier,
      { kind: "activity-group", parts: [{ id: "old-work" }] },
      { kind: "context-group", parts: [change] },
      { kind: "activity-group", parts: [{ id: "new-work" }] },
      { kind: "context-group", parts: [liveChange] },
    ]);
    expect(input).toEqual([
      earlier,
      tool("old-work"),
      baseline,
      change,
      tool("new-work"),
      liveChange,
    ]);
  });

  // Context run boundaries and recovered/current work-log separation are covered
  // by presentation-finish-workflow. Keep shell-command classification here:
  // ActivityGroup does not currently expose a command-only group's disclosure.
  it("groups restored shell commands as compacted activity", () => {
    const command: UiPart = {
      id: "old-command",
      kind: "command",
      origin: "compacted",
      command: "pwd",
      output: "/project",
      excludeFromContext: false,
      state: "success",
    };
    expect(groupTranscriptParts([command])).toMatchObject([
      { kind: "activity-group", parts: [{ id: "old-command", origin: "compacted" }] },
    ]);
  });
});

describe("transcriptItemKeys", () => {
  const text = (id: string, renderKey?: string): UiPart => ({
    id,
    kind: "text",
    role: "assistant",
    renderKey,
    text: id,
    status: "complete",
  });

  it("keys assistant text by render key and falls back to ids for duplicates", () => {
    expect(
      transcriptItemKeys([
        text("entry-a-text-0", "assistant-1-text-0"),
        text("entry-b-text-0", "assistant-1-text-0"),
        text("entry-c-text-0"),
        tool("tool-1"),
      ]),
    ).toEqual(["assistant-1-text-0", "entry-b-text-0", "entry-c-text-0", "tool-1"]);
  });
});
