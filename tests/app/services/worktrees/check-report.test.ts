import { describe, expect, it } from "vitest";
import { checkReportIn } from "../../../../src/services/worktrees/check-report";

const link = { name: "Open preview", url: "https://example.com/builds/7" };
const read = (value: unknown) => checkReportIn(JSON.stringify(value));

describe("what a check command says about itself", () => {
  it("is a status, a link or both", () => {
    expect(read({ status: "12 of 40 pages built", ...link })).toEqual({
      status: "12 of 40 pages built",
      link,
    });
    expect(read({ status: "Starting" })).toEqual({ status: "Starting" });
    expect(read({ ...link, later: true })).toEqual({ link });
    // This takes back what it said before.
    expect(read({})).toEqual({});
  });

  it.each(["", "{", '{"status": "half', "text", "null", "[]", '"text"', "7"])(
    "is unknown for %j",
    (text) => expect(checkReportIn(text)).toBeUndefined(),
  );

  it.each([
    "javascript:alert(1)",
    "file:///etc/passwd",
    "cake://session/1",
    "mailto:a@example.com",
    "/relative",
    "https://",
    "https://github.com@example.com/",
    `https://example.com/${"a".repeat(3_000)}`,
    7,
    null,
  ])("has no link to %j", (url) =>
    expect(read({ status: "Running", name: "Open", url })).toEqual({ status: "Running" }),
  );

  it("needs a name for its link, and ignores what is no text", () => {
    expect(read({ url: link.url })).toEqual({});
    expect(read({ name: "  ", url: link.url, status: { deep: 1 } })).toEqual({});
  });

  it("is one short line of plain text", () => {
    expect(
      read({ status: " \u001b[31m3 of 5\u001b[0m\n\tdone\u0000\u202e ", ...link, name: "a\nb" }),
    ).toEqual({ status: "3 of 5 done", link: { name: "a b", url: link.url } });
    const { status, link: long } = read({
      status: "✓".repeat(500),
      ...link,
      name: "n".repeat(99),
    })!;
    expect(status).toBe(`${"✓".repeat(159)}…`);
    expect(long?.name).toBe(`${"n".repeat(39)}…`);
  });
});
