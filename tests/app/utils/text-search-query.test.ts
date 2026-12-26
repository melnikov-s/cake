import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { textSearch } from "../../../src/utils/text-search-query";

const texts = [
  "Open cake://session/abc?message=1 now",
  "See src/utils/text-search-query.ts",
  "The follow-up is late",
  'A 5" screen and {"a":1}',
  "Don't stop",
];
const db = new DatabaseSync(":memory:");
db.exec("CREATE VIRTUAL TABLE t USING fts5(text, tokenize='unicode61')");
for (const text of texts) db.prepare("INSERT INTO t VALUES (?)").run(text);
/** The best match, which also proves that SQLite accepts the expression. */
const best = (query: string) =>
  db
    .prepare("SELECT text FROM t WHERE t MATCH ? ORDER BY bm25(t) LIMIT 1")
    .get(textSearch(query).expression ?? "")?.text;

describe("textSearch", () => {
  it.each([
    ["cake://session/abc?message=1", texts[0]],
    ["+cake://session/abc", texts[0]],
    ["src/utils/text-search-query.ts", texts[1]],
    ["follow-up", texts[2]],
    ['5" screen', texts[3]],
    ['{"a":1}', texts[3]],
    ["don't", texts[4]],
    ['"stop', texts[4]],
    ["“don’t stop”", texts[4]],
    ["--stop", texts[4]],
    ['stop NEAR( AND "', texts[4]],
  ])("takes %s as text", (query, expected) => {
    expect(best(query)).toBe(expected);
  });

  it("accepts a query as long as an agent may send", () => {
    const words = Array.from({ length: 200 }, (_, index) => `+w${index}`).join(" ");
    expect(best(words)).toBeUndefined();
    expect(best(words.replaceAll("+", "stop -"))).toBe(texts[4]);
  });

  it("keeps the words of a phrase that are left out elsewhere", () => {
    expect(textSearch("the screen").expression).toBe('"screen"');
    expect(textSearch('"the screen"').required).toEqual(["the screen"]);
  });
});
