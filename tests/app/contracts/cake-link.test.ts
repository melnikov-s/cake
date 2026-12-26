import { describe, expect, it } from "vitest";
import {
  brokenCakeLinks,
  brokenCakeLinksNote,
  cakeLinkForms,
  parseCakeLink,
  todoLink,
} from "../../../src/contracts/conversations/cake-link";

const id = "ed7e3267-19ed-4e44-8a9b-3c44dd8f790c";
const chat = `project-chat:${"a".repeat(64)}`;

describe("Cake links", () => {
  it.each([
    [todoLink(id), { type: "todo", todoId: id }],
    ["cake://session/s1?message=m1", { type: "session", sessionId: "s1", messageId: "m1" }],
    ["cake://artifact/plan@r2", { type: "artifact", reference: "cake://artifact/plan@r2" }],
    [
      `cake://subagent/${encodeURIComponent(chat)}/${id}`,
      { type: "subagent", parentSessionId: chat, handleId: id },
    ],
    [`cake://canvas/${chat}/${id}@r1`, { type: "canvas", projectChatId: chat, cardId: id }],
  ])("opens %s", (href, link) => {
    expect(parseCakeLink(href)).toMatchObject(link);
  });

  it.each([
    "cake://task/9",
    "cake://todo/9",
    `cake://todo/${id}/more`,
    `cake://todo/${id}?message=1`,
    "cake://todo/ed7e3267-19ed-1e44-8a9b-3c44dd8f790c",
    "cake://session/",
    "cake://session/s1?other=1",
    "cake://artifact/a/b",
    "cake:todo/1",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://example.com",
  ])("does not open %s", (href) => {
    expect(parseCakeLink(href)).toBeUndefined();
  });

  it("states a form for every link type", () => {
    for (const type of ["session", "todo", "artifact", "subagent", "canvas"])
      expect(cakeLinkForms).toContain(`cake://${type}/`);
  });

  it("finds the links in a reply that open nothing, each once, but not in code", () => {
    const reply = [
      `[a to-do](${todoLink(id)}) [one](cake://task/9) [again](cake://task/9) <cake://nowhere/1>`,
      "`[inline](cake://code/1)`",
      "```md\n[fenced](cake://code/2)\n```",
      '[titled](cake://todo/9 "Title") [site](https://example.com)',
    ].join("\n\n");
    expect(brokenCakeLinks(reply)).toEqual(["cake://task/9", "cake://nowhere/1", "cake://todo/9"]);
    expect(brokenCakeLinksNote(brokenCakeLinks(reply))).toContain('"cake://task/9"');
  });
});
