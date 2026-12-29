/** Text that a person or a test can see: words in quotes, in JSX or in a test attribute. */
export function changedUiText(diff: string) {
  const found = new Set<string>();
  for (const line of diff.split("\n")) {
    if (!/^[-+](?![-+])/.test(line)) continue;
    for (const [, quoted, between, alone] of line.matchAll(
      /["'`]([^"'`\\]{4,80})["'`]|>([^<>{}]{4,80})<\/|^[-+]\s+([A-Z][\w ,.'’-]{3,80})$/g,
    )) {
      const text = (quoted ?? between ?? alone ?? "").trim();
      const code =
        /[/$]|^[@.]|^[a-z][\w-]*$|[a-z]-\[|:[a-z]|\b(flex|text|bg|border|size|min|max|[mp][xytblr]?|gap)-/;
      if (/[A-Za-z]{3}/.test(text) && !code.test(text)) found.add(text);
    }
    for (const [, value] of line.matchAll(/data-[a-z-]+="([\w-]{4,})"/g)) found.add(value!);
  }
  return [...found];
}

/** Specs that contain changed text, best match first. Text that few specs share counts for more. */
export function specsWithText(
  texts: string[],
  specs: { path: string; source: string }[],
  mostSpecs = 20,
) {
  const scores = new Map<string, { score: number; text: string }>();
  for (const text of texts) {
    const matches = specs.filter(({ source }) => source.includes(text));
    // Text in this many specs, such as "Cake", says nothing about which one is affected.
    if (matches.length > mostSpecs) continue;
    for (const { path } of matches) {
      const previous = scores.get(path);
      scores.set(path, {
        score: (previous?.score ?? 0) + 1 / matches.length,
        text: previous?.text ?? text,
      });
    }
  }
  return [...scores]
    .sort(([, a], [, b]) => b.score - a.score)
    .map(([path, { text }]) => ({ path, text }));
}
