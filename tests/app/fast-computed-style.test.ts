// @vitest-environment jsdom
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { quickTest } from "../helpers/fast-computed-style";

const page = `
  <style>
    p, .note { color: rgb(1, 2, 3); }
    li:nth-child(2) > B { visibility: hidden; }
    a[title="one, two > three"] { display: block; }
    @keyframes spin { from { opacity: 0; } to { opacity: 1; } }
    @media screen { section h1 { display: none; } }
  </style>
  <section><h1>One</h1><article><h1>Two</h1></article></section>
  <p>Text <b>bold</b> <span class="note">note</span></p>
  <ul><li>1</li><li><b>2</b><ol><li>3</li></ol></li></ul>
  <a title="one, two > three">link</a><a title="other">link</a>
  <div hidden>hidden</div><div style="pointer-events: none"><button disabled>No</button></div>
  <dialog>closed</dialog><dialog open>open</dialog>
  <form><input type="hidden"><input type="search"><input type="checkbox"><textarea dir="auto"></textarea>
  <select disabled><option>1</option></select></form>
  <table><tbody><tr><th>h</th><td>d</td></tr></tbody></table>
  <svg><linearGradient></linearGradient><text>t</text></svg>`;

const styles = (root: Document, compute: typeof getComputedStyle) =>
  [...root.querySelectorAll("*")].map((element) => {
    const style = compute(element);
    return {
      tag: element.tagName,
      display: style.display,
      visibility: style.getPropertyValue("visibility"),
      pointerEvents: style.pointerEvents,
      color: style.color,
      background: style.getPropertyValue("background-color"),
      gap: style.gap,
      unknown: style.getPropertyValue("--none"),
      properties: Array.from(style),
      text: style.cssText,
    };
  });

it("computes the same styles as jsdom, also after the page changed", () => {
  const { window: plain } = new JSDOM(`<!doctype html><html><head></head><body></body></html>`);
  const both = [document, plain.document];
  // Other files that shared this window may have left a title or styles.
  document.head.replaceChildren();
  const change = (apply: (root: Document) => void) => {
    both.forEach(apply);
    expect(styles(document, getComputedStyle)).toEqual(
      styles(plain.document, plain.getComputedStyle.bind(plain)),
    );
  };
  // Removing a focused control in an earlier test can leave the shared body matching :focus.
  const clearFocus = (root: Document) => {
    const field = root.querySelector("textarea")!;
    field.focus();
    field.blur();
  };
  change((root) => {
    root.body.innerHTML = page;
    clearFocus(root);
  });
  change((root) => root.querySelector<HTMLElement>("p")!.style.setProperty("display", "none"));
  change((root) => root.querySelector("dialog")!.setAttribute("open", ""));
  change((root) => root.querySelector("[hidden]")!.removeAttribute("hidden"));
  change((root) => root.querySelector("ul")!.append(root.querySelector("b")!));
  change((root) => root.querySelector("style")!.remove());
  change((root) => root.querySelector("ul")!.setAttribute("style", "visibility: hidden"));
  change((root) => {
    const input = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    input.focus();
    input.remove();
  });
  both.forEach(clearFocus);
});

it("shows later changes in a style that was read before, as a browser does", () => {
  document.body.innerHTML = `<div><span>text</span></div>`;
  const style = getComputedStyle(document.querySelector("span")!);
  expect([style.display, style.visibility]).toEqual(["", "visible"]);
  document.querySelector("div")!.style.visibility = "hidden";
  document.querySelector("span")!.style.display = "block";
  expect([style.display, style.visibility]).toEqual(["block", "hidden"]);
});

it("follows a part of the page that is taken out, changed and put back", () => {
  document.body.innerHTML = `<div><span>text</span></div>`;
  const parent = document.querySelector("div")!;
  const child = document.querySelector("span")!;
  expect(getComputedStyle(child).visibility).toBe("visible");
  parent.remove();
  parent.style.visibility = "hidden";
  document.body.append(parent);
  expect(getComputedStyle(child).visibility).toBe("hidden");
});

it.each([
  ["address, Blockquote,\n center", { div: false, blockquote: undefined }],
  ["address, blockquote", { div: false, blockquote: true }],
  ["ul ul, ol > li", { ol: false, li: undefined }],
  [`input[type="hidden"], button:focus`, { a: false, input: undefined, button: undefined }],
  ["[hidden]", { div: false }],
  ["p, .note", { div: undefined }],
  [":root", { html: undefined }],
  ["a *", { p: undefined }],
  ["dialog:not([open])", { p: undefined }],
  [`a[title="one, two"]`, { p: undefined }],
  ["svg|a", { p: undefined }],
  [undefined, { p: undefined }],
])("answers %s only where the tag or attribute decides it", (selector, answers) => {
  const test = quickTest(selector);
  for (const [tag, answer] of Object.entries(answers))
    expect(test(document.createElement(tag)), tag).toBe(answer);
});
