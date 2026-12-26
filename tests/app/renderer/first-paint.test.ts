import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const page = read("src/renderer/browser/index.html");
const styles = read("src/renderer/styles.css");

/** The values a custom property gets, in source order: light, then dark. */
const values = (source: string, name: string) =>
  [...source.matchAll(new RegExp(`\\s--${name}:\\s*([^;]+);`, "g"))].map((match) => match[1]!);

describe("the page before the app starts", () => {
  it.each([
    ["page", "background"],
    ["ink", "foreground"],
    ["quiet", "muted-foreground"],
  ])("paints --%s with the app's --%s, light and dark", (own, token) => {
    const [light, dark] = values(styles, token);
    expect(light).toMatch(/^oklch/);
    expect(values(page, own)).toEqual([light, dark]);
  });

  it("needs no inline script, which the page's policy refuses", () => {
    expect(page).not.toMatch(/<script(?![^>]*\ssrc=)/);
  });
});
