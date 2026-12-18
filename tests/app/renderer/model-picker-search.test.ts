import { expect, it } from "vitest";
import { modelSearchTerms, rankModelMatches } from "../../../src/renderer/lib/model-picker-search";

const catalog = [
  { name: "Xastra 6.3", id: "preview-6.3", provider: "Alpha" },
  { name: "Astraeus 6.3", id: "astraeus-6.3", provider: "Alpha" },
  { name: "GPT 6.2 Astra", id: "gpt-6.2-astra", provider: "OpenAI Codex" },
  { name: "GPT 6.30 Astra", id: "gpt-6.30-astra", provider: "OpenAI Codex" },
  { name: "GPT 6.3 Astra", id: "gpt-6.3-astra", provider: "OpenAI Codex" },
  { name: "GPT 6.3 Astra", id: "gpt-6.3-astra", provider: "Router" },
  { name: "Astra 6.3", id: "astra-6.3-preview", provider: "Beta" },
  { name: "Astor 6.3", id: "astor-6.3", provider: "Beta" },
];

function search(query: string) {
  return rankModelMatches(catalog, modelSearchTerms(query), (model) => ({
    names: [model.name, model.id],
    qualifiers: [model.provider],
  }));
}

it("ranks exact phrases and words ahead of prefixes and substrings, preserving catalog ties", () => {
  expect(search("Astra 6.3")).toEqual([catalog[6], catalog[4], catalog[5], catalog[1], catalog[0]]);
});

it("combines partial words, model IDs and providers regardless of case, punctuation and term order", () => {
  expect(search("CoDeX / AST 6_3 gpt")).toEqual([catalog[4]]);
  expect(search("alpha preview 6-3")).toEqual([catalog[0]]);
});

it("matches single edits and adjacent swaps in names without guessing numeric versions", () => {
  for (const typo of ["asrta", "astraa", "asta", "astxa"]) {
    expect(search(`6.3 ${typo} codex`)).toEqual([catalog[4]]);
  }
  expect(search("Astra 6.2")).toEqual([catalog[2]]);
  expect(search("Astra 6.03")).toEqual([]);
  expect(search("Astra 6.4")).toEqual([]);
});
