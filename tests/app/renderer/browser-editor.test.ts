/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import { pageHasEditor } from "../../../src/renderer/client/browser-editor";

const port = '<meta name="cake-editor-port" content="4318">';
const origin = (value: string) => `<meta name="cake-editor-origin" content="${value}">`;

it.each([
  ["http://192.168.1.4:4317/", port, true],
  ["http://192.168.1.4:4317/chat/1?x=1", port + origin("https://editor.example"), true],
  ["https://cake.example/", port + origin("https://editor.example"), true],
  // The desktop's internet address, and an HTTPS proxy without an origin for the editor.
  ["https://cake.example/", "", false],
  ["https://cake.example/", port, false],
  ["https://cake.example/", port + origin("https://cake.example"), false],
  ["http://192.168.1.4:4317/", "", false],
  ["http://192.168.1.4:4318/", port, false],
])("knows from the page at %s with %s that it has an editor: %s", (href, tags, expected) => {
  const page = new DOMParser().parseFromString(`<head>${tags}</head>`, "text/html");
  expect(pageHasEditor(page, { href })).toBe(expected);
});
