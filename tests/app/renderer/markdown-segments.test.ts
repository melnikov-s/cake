import { describe, expect, it } from "vitest";
import { fencedCodeRanges, markdownSegments } from "../../../src/renderer/lib/markdown-segments";

const fences = (lines: readonly string[]) => {
  const markdown = lines.join("\n");
  return fencedCodeRanges(markdown).map(({ start, end }) => markdown.slice(start, end).split("\n"));
};

describe("fencedCodeRanges", () => {
  it.each<[string, string[], string[][]]>([
    [
      "a shorter run does not close a fence",
      ["````md", "```", "a", "```", "````", "after"],
      [["````md", "```", "a", "```", "````"]],
    ],
    ["a longer run closes a fence", ["```", "a", "`````  ", "after"], [["```", "a", "`````  "]]],
    [
      "the other character does not close a fence",
      ["~~~", "```", "~~~", "after"],
      [["~~~", "```", "~~~"]],
    ],
    [
      "a run with an info string does not close a fence",
      ["```", "```ts", "```", "after"],
      [["```", "```ts", "```"]],
    ],
    [
      "a run after other text or four spaces does not close a fence",
      ["```", "a ```", "    ```", "   ```", "after"],
      [["```", "a ```", "    ```", "   ```"]],
    ],
    ["a tilde fence can have backticks in its info string", ["~~~ a`b", "x"], [["~~~ a`b", "x"]]],
    ["a backtick fence cannot", ["```a``` text", "after"], []],
    ["two markers, or a marker inside a line, open nothing", ["``", "a ```", "~~"], []],
    ["indented code opens nothing", ["    ```", "    a"], []],
    ["an unclosed fence runs to the end", ["```ts", "a", "", "b"], [["```ts", "a", "", "b"]]],
    [
      "Windows line endings",
      ["```\r", "a\r", "```\r", "after\r", "~~~\r", "b"],
      [
        ["```\r", "a\r", "```\r"],
        ["~~~\r", "b"],
      ],
    ],
    [
      "a fence in a nested list item, with a blank line in it",
      ["- a", "  1. b", "", "     ```", "", "     c", "     ```", "after"],
      [["```", "", "     c", "     ```"]],
    ],
    ["a fence indented with a tab in a list item", ["- a", "", "\t```", "\tb"], [["```", "\tb"]]],
    [
      "a fence on the line of the list marker",
      ["- ```", "  a", "  ```", "b"],
      [["```", "  a", "  ```"]],
    ],
    ["the end of a list item ends its fence", ["- ```", "  a", "after"], [["```", "  a"]]],
    ["the end of a quote ends its fence", ["> ```", "> a", "after"], [["```", "> a"]]],
    [
      "a fence in a quote closes in the quote",
      ["> ````", "> ```", "> ````", "> after"],
      [["````", "> ```", "> ````"]],
    ],
  ])("%s", (_rule, lines, expected) => {
    expect(fences(lines)).toEqual(expected);
  });
});

describe("markdownSegments", () => {
  it("separates prose, links, inline code and fences without changing the text", () => {
    const markdown = "See [a](b.ts) and `c`.\n\n````\n```\n[d](e.ts)\n````\n![f](g.png)";
    const segments = markdownSegments(markdown);
    expect(segments).toEqual([
      { kind: "text", source: "See " },
      { kind: "link", source: "[a](b.ts)" },
      { kind: "text", source: " and " },
      { kind: "code", source: "`c`" },
      { kind: "text", source: ".\n\n" },
      { kind: "code", source: "````\n```\n[d](e.ts)\n````" },
      { kind: "text", source: "\n" },
      { kind: "link", source: "![f](g.png)" },
    ]);
  });

  it("protects the code at every point while a message with a fence streams in", () => {
    const before = "See [a](b.ts):\n\n";
    const fence = "````md\n```ts\n[c](d.ts)\n```\ncake://artifact/e\n````";
    const markdown = `${before}${fence}\nThen [f](g.ts).`;
    for (let length = before.length + 3; length <= markdown.length; length++) {
      const segments = markdownSegments(markdown.slice(0, length));
      const code = markdown.slice(before.length, Math.min(length, before.length + fence.length));
      expect(segments.map(({ source }) => source).join("")).toBe(markdown.slice(0, length));
      expect(segments.filter(({ kind }) => kind === "code")).toEqual([
        { kind: "code", source: code },
      ]);
    }
  });
});
