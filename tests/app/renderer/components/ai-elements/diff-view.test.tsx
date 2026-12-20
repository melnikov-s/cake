/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { waitFor } from "@testing-library/react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiffView } from "../../../../../src/renderer/components/ai-elements/diff-view";
import { languageForSource } from "../../../../../src/renderer/components/ai-elements/code";

describe("DiffView", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("preserves indentation and highlights the file language", async () => {
    await act(async () => {
      root.render(
        <DiffView
          filePath="src/app.ts"
          diff={"@@ -1,0 +1,2 @@\n+  const value = true;\n+\treturn value;"}
        />,
      );
    });
    await waitFor(() => expect(container.querySelector(".syntax-token")).not.toBeNull());

    const rows = [...container.querySelectorAll<HTMLElement>('[role="row"]')].slice(1);
    expect(rows[0]?.querySelector("code")?.textContent).toBe("+  const value = true;");
    expect(rows[1]?.querySelector("code")?.textContent).toBe("+\treturn value;");
  });

  it.each([
    {
      format: "unified hunk",
      diff: "@@ -7,3 +9,3 @@\n 42 context\n-123 start\n+12 checks passed\n after",
      expected: [
        ["7", "9", " 42 context"],
        ["8", "", "−123 start"],
        ["", "10", "+12 checks passed"],
        ["9", "11", " after"],
      ],
    },
    {
      format: "Pi numbered display",
      diff: "  7 42 context\n- 8 123 start\n+ 8 12 checks passed\n  9 after",
      expected: [
        ["7", "7", " 42 context"],
        ["8", "", "−123 start"],
        ["", "8", "+12 checks passed"],
        ["9", "9", " after"],
      ],
    },
  ])("keeps numeric content and line numbers separate in a $format", ({ diff, expected }) => {
    act(() => root.render(<DiffView diff={diff} highlightCode={false} />));
    const rows = container.querySelectorAll('[role="row"]:has([aria-label])');
    expect(Array.from(rows, (row) => Array.from(row.children, (cell) => cell.textContent))).toEqual(
      expected,
    );
  });

  it("copies the file path from the diff header", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    act(() => {
      root.render(<DiffView filePath="src/app.ts" diff="@@ -1 +1 @@\n-old\n+new" />);
    });

    const copy = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy src/app.ts"]',
    )!;
    await act(async () => copy.click());

    expect(writeText).toHaveBeenCalledWith("src/app.ts");
    expect(copy.getAttribute("aria-label")).toBe("Copied src/app.ts");
  });

  it("maps common source extensions to syntax languages", () => {
    expect(languageForSource("src/app.ts")).toBe("typescript");
    expect(languageForSource("src/app.js")).toBe("javascript");
    expect(languageForSource("src/styles.css")).toBe("css");
    expect(languageForSource("src/index.html")).toBe("html");
  });
});
