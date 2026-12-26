import { describe, expect, it } from "vitest";
import {
  markdownLinkTargets,
  removeMarkdownLinks,
  shouldRenderMarkdown,
} from "../../../src/utils/markdown";

describe("shouldRenderMarkdown", () => {
  it.each([
    "# Heading",
    "A **bold** choice",
    "Use `pnpm test`",
    "- first\n- second",
    "> quoted text",
    "[Cake](https://example.com)",
    "https://example.com",
    "```ts\nconst answer = 42;\n```",
    "| Name | Score |\n| --- | ---: |\n| Cake | 10 |",
    "Before  \nafter",
  ])("detects formatting in %j", (source) => {
    expect(shouldRenderMarkdown(source)).toBe(true);
  });

  it.each([
    "An ordinary sentence.",
    "First line\nSecond line",
    "Issue #1 is still open.",
    "The temperature is -5 degrees.",
    "Use *args and **kwargs in Python.",
    "Price: $20",
    "<div>HTML is not rendered by Cake</div>",
  ])("leaves plain text unchanged in %j", (source) => {
    expect(shouldRenderMarkdown(source)).toBe(false);
  });
});

describe("removeMarkdownLinks", () => {
  const known = "cake://session/one?message=two";
  const remove = (source: string) => removeMarkdownLinks(source, (target) => target === known);

  it.each([
    ["[**bold** label](sessions/)", "**bold** label"],
    ["[label]()", "label"],
    ["[label](sessions/latest report)", "label"],
    ["[label][ref]\n\n[ref]: https://example.com", "label\n\n"],
    ["![chart](chart.png)", "chart"],
    ["[[label](sessions/)](https://example.com)", "label"],
    ["See https://example.com/a.", "See example.com/a."],
    ["See <https://example.com/a>.", "See example.com/a."],
    ["See www.example.com.", "See example.com."],
    ["See cake://artifact/plan.", "See artifact/plan."],
    ["`stray https://example.com/a", "`stray example.com/a"],
  ])("replaces a rejected link in %j", (source, expected) => {
    expect(remove(source)).toBe(expected);
    expect(markdownLinkTargets(remove(source))).toEqual([]);
  });

  it.each([
    `Read the [retry report](${known}).`,
    `Read <${known}>.`,
    "Use `[label](sessions/)` and items[0].",
    "Ask dev@example.com.",
    "No links here.",
  ])("leaves %j unchanged", (source) => {
    expect(remove(source)).toBe(source);
  });
});
