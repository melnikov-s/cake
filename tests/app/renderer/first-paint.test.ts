import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { scheduledColorScheme } from "../../../src/renderer/lib/dynamic-theme";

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

describe("the first paint on a device with its own appearance", () => {
  const [, path] = page.match(/<script src="(\/assets\/first-paint-[^"]+)"/)!;
  const script = read(`src/renderer/public${path}`);

  function paint(saved: unknown, { systemDark = false, now = new Date() } = {}) {
    const { window } = new JSDOM(page.replace(/<script[^>]*><\/script>/g, ""), {
      url: "http://cake.test",
      runScripts: "outside-only",
      beforeParse(target) {
        target.matchMedia = ((query: string) => ({
          matches: query.includes("dark") === systemDark,
        })) as typeof target.matchMedia;
      },
    });
    if (saved !== undefined)
      window.localStorage.setItem(
        "cake.browser.first-paint.v1",
        typeof saved === "string" ? saved : JSON.stringify(saved),
      );
    window.Date = class extends Date {
      constructor() {
        super(now.getTime());
      }
    } as DateConstructor;
    window.eval(script);
    const { document } = window;
    const rules = [...document.querySelector("style")!.sheet!.cssRules];
    const media = (rules as CSSMediaRule[]).find(({ cssText }) =>
      /--ink: oklch\(0\.94/.test(cssText),
    )!;
    const base = (rules as CSSStyleRule[]).find(
      ({ selectorText }) => selectorText === ".page-loading",
    )!;
    const [light, dark] = [
      ...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
    ];
    return {
      mode: document.documentElement.dataset.theme,
      darkRules: media.media.mediaText,
      ink: base.style.getPropertyValue("--ink"),
      bars: [light!.content, dark!.content],
    };
  }

  it("has the hash of its content in its name, because browsers keep it for a year", () => {
    const hash = createHash("sha256").update(script).digest("hex").slice(0, 8);
    expect(path).toBe(`/assets/first-paint-${hash}.js`);
  });

  it("leaves the page to the system's mode when nothing readable is saved", () => {
    for (const saved of [undefined, "{"])
      expect(paint(saved)).toMatchObject({
        mode: undefined,
        darkRules: "(prefers-color-scheme: dark)",
        bars: ["#d3dae1", "#060708"],
      });
  });

  it("shows the device's mode instead of the system's", () => {
    expect(paint({ mode: "dark" })).toMatchObject({
      mode: "dark",
      darkRules: "all",
      bars: ["#060708", "#060708"],
    });
    expect(paint({ mode: "light" }, { systemDark: true })).toMatchObject({
      mode: "light",
      darkRules: "not all",
      bars: ["#d3dae1", "#d3dae1"],
    });
    expect(paint({ mode: "system" }, { systemDark: true }).mode).toBe("dark");
  });

  it("shows the colors of the chosen theme", () => {
    const dark = { "--ink": "#eeeeee", "--chassis": "#0a1520" };
    expect(paint({ mode: "dark", dark })).toMatchObject({
      mode: "dark",
      ink: "#eeeeee",
      bars: ["rgb(10, 21, 32)", "rgb(10, 21, 32)"],
    });
  });

  it.each([
    ["19:00", "07:00"],
    ["07:00", "19:00"],
    ["07:00", "07:00"],
  ])("follows the schedule from %s to %s as the app does", (start, end) => {
    for (const time of ["00:00", "06:59", "07:00", "18:59", "19:00", "23:59"]) {
      const now = new Date(`2026-06-01T${time}:00`);
      expect(paint({ mode: "system", schedule: [start, end] }, { now }).mode).toBe(
        scheduledColorScheme(now, start, end),
      );
    }
  });
});
