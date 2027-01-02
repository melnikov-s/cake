import { describe, expect, it } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { conversationFiles } from "../../../src/renderer/lib/conversation-files";

const text = (
  id: string,
  body: string,
  extra: Partial<Extract<UiPart, { kind: "text" }>> = {},
): UiPart => ({ kind: "text", id, role: "assistant", text: body, status: "complete", ...extra });
const image = (id: string, name: string): UiPart => ({
  kind: "attachment",
  id,
  name,
  mediaType: "image/png",
  attachmentKind: "image",
  data: "cG5n",
});
const tool = (id: string, extra: Partial<Extract<UiPart, { kind: "tool" }>>): UiPart => ({
  kind: "tool",
  id,
  name: "read",
  input: "",
  state: "success",
  ...extra,
});
const pixels = { type: "image" as const, data: "cG5n", mimeType: "image/png" };
const names = (parts: readonly UiPart[]) => conversationFiles(parts).map(({ name }) => name);

describe("the files of a conversation", () => {
  it("follow the order on screen, with several in one message", () => {
    expect(
      names([
        text("question", "Compare these", { role: "user" }),
        image("first", "first.png"),
        image("second", "second.png"),
        tool("look", {
          filePath: "/tmp/read.png",
          outputContent: [{ type: "text", text: "Read" }, pixels],
        }),
        text("answer", "![Before](/tmp/before.png) and ![After](https://example.com/after.png)"),
      ]),
    ).toEqual(["first.png", "second.png", "read.png", "Before", "After"]);
  });

  it("leave out what is not shown as a file", () => {
    expect(
      conversationFiles([
        text("code", "```md\n![No](/tmp/no.png)\n```\n`![No](/tmp/no.png)`"),
        text("typed", "![No](/tmp/no.png)", { role: "user" }),
        text("links", "[Code](src/app.ts), [site](https://example.com/a.png)"),
        text("prose", "See cake://artifact/report and ![x](cake://artifact/report) here"),
      ]),
    ).toEqual([]);
  });

  it("include linked pictures, sound and video with their type", () => {
    expect(
      conversationFiles([
        text("links", "[Shot](/tmp/shot.png) [Talk](/tmp/talk.mp3) [Clip](clips/demo.mp4:12)"),
      ]).map(({ name, type }) => [name, type]),
    ).toEqual([
      ["shot.png", "image"],
      ["talk.mp3", "audio"],
      ["demo.mp4", "video"],
    ]);
  });

  it("count a file once per message, and every message that shows it", () => {
    const twice = "![Shot](/tmp/shot.png)\n\n[Open it](/tmp/shot.png)";
    expect(conversationFiles([text("one", twice), text("two", twice)]).map((f) => f.key)).toEqual([
      "one:file:/tmp/shot.png",
      "two:file:/tmp/shot.png",
    ]);
  });

  it("leave the type of an artifact open, and count a publication with its embed once", () => {
    const parts = [
      tool("published", { artifactId: "report", artifactRevision: 2 }),
      text("answer", "![Report](cake://artifact/report)\n\n![Other](cake://artifact/other)"),
    ];
    expect(conversationFiles(parts).map(({ type, source }) => [type, source])).toEqual([
      [undefined, { kind: "artifact", reference: "cake://artifact/report@r2" }],
      [undefined, { kind: "artifact", reference: "cake://artifact/other" }],
    ]);
  });
});
