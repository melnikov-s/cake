/** @vitest-environment jsdom */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Attachment, UiPart } from "../../../src/contracts/conversations/session-contract";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import { promptText } from "../../../src/services/pi/runtime/user-message-transport";
import {
  transcriptItemParts,
  groupTranscriptParts,
} from "../../../src/utils/chat-transcript-items";
import { orderingAnnotation, orderingFile } from "../../fixtures/user-message-content";
import { renderTranscriptRendering } from "./transcript-rendering-workflow-fixture";

afterEach(cleanup);

function parts(body: string, file: boolean, annotation: boolean): UiPart[] {
  const attachments: Attachment[] = [
    // Deliberately put annotations first in transport; display order is semantic.
    ...(annotation ? [{ kind: "annotation" as const, annotations: [orderingAnnotation] }] : []),
    ...(file ? [orderingFile] : []),
  ];
  return replayUserMessage(body, attachments);
}

function replayUserMessage(body: string, attachments: Attachment[]) {
  return projectSessionEntries([
    {
      type: "message",
      id: "input",
      parentId: null,
      timestamp: new Date(0).toISOString(),
      message: { role: "user", timestamp: 0, content: promptText(body, attachments) },
    },
  ]);
}

function assertOrder(container: HTMLElement, file: boolean, annotation: boolean, body: string) {
  const message = container.querySelector('[data-slot="message"]')!;
  expect(message).not.toBeNull();
  expect(within(message as HTMLElement).getAllByText("You", { exact: true })).toHaveLength(1);
  const actual = Array.from(
    message.querySelectorAll(
      ':scope > [data-slot="message-label"], :scope > [data-part-id], :scope > [data-slot="sent-annotations"], :scope > [data-slot="message-content"]',
    ),
    (element) => {
      if (element.getAttribute("data-slot") === "message-label") return "author";
      if (element.getAttribute("data-slot") === "message-content") return "body";
      if (element.getAttribute("data-slot") === "sent-annotations") return "annotations";
      return "attachments";
    },
  );
  expect(actual).toEqual([
    "author",
    ...(file ? ["attachments"] : []),
    ...(annotation ? ["annotations"] : []),
    ...(body.trim() ? ["body"] : []),
  ]);
  expect(message.querySelectorAll('[data-slot="message-content"]')).toHaveLength(
    body.trim() ? 1 : 0,
  );
  // Human actions, when offered, use the shared action bar along the message's right edge.
  const toolbars = message.querySelectorAll('[data-slot="message-action-toolbar"]');
  expect(toolbars.length).toBeLessThanOrEqual(1);
  for (const toolbar of toolbars) expect(toolbar.classList.contains("justify-end")).toBe(true);
}

describe("shared human message content order", () => {
  it.each([
    ["annotation only", false, true, ""],
    ["attachment only", true, false, ""],
    ["both without body", true, true, ""],
    ["both with body", true, true, "Read this content"],
    ["annotation with body", false, true, "Read this annotation"],
    ["attachment with body", true, false, "Read this file"],
    ["ordinary text", false, false, "Just text"],
    ["whitespace body", true, true, "   "],
  ] as const)(
    "%s: author, attachments, annotations, optional body, once",
    (_name, file, annotation, body) => {
      using fixture = renderTranscriptRendering(parts(body, file, annotation));
      assertOrder(fixture.container, file, annotation, body);
      expect(screen.queryAllByRole("button", { name: "Copy message" })).toHaveLength(
        body.trim() ? 1 : 0,
      );
      if (annotation) {
        const section = screen.getByRole("region", { name: "Annotations" });
        expect(within(section).getByText(orderingAnnotation.comment!)).toBeDefined();
      }
    },
  );

  it("shows a replayed annotation once per message without merging separately authored copies", () => {
    const second = { ...orderingAnnotation, id: crypto.randomUUID() };
    const saved = replayUserMessage("", [
      { kind: "annotation", annotations: [orderingAnnotation, second] },
    ]);
    // The snapshot can overtake the matching live part. Their part IDs differ,
    // but both refer to the same two annotations on this annotation-only turn.
    using fixture = renderTranscriptRendering([
      ...saved,
      {
        id: "live-user-3-annotation-0",
        kind: "annotation",
        annotations: [orderingAnnotation, second],
      },
    ]);
    const section = screen.getByRole("region", { name: "Annotations" });
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    expect(within(section).getAllByText(orderingAnnotation.comment!)).toHaveLength(2);
  });

  it("renders every excerpt and full comment in order and discloses only the chosen excerpt", async () => {
    const short = "A short excerpt.\n\nIts second paragraph.";
    const long = `Start of the selection.\n\n${"Continue the selected passage. ".repeat(24)}End of the selection.`;
    const multiline = Array.from({ length: 8 }, (_, index) => `Line ${index + 1}`).join("\n");
    const comment = `First paragraph.\n\n${"Keep all of these notes. ".repeat(100)}Last paragraph.`;
    const body = `Typed message.\n\n${"Keep the entire typed message. ".repeat(100)}Message end.`;
    using fixture = renderTranscriptRendering(
      replayUserMessage(body, [
        {
          kind: "annotation",
          annotations: [
            { ...orderingAnnotation, selectedText: short },
            {
              ...orderingAnnotation,
              id: "00000000-0000-4000-8000-000000000003",
              selectedText: long,
              comment,
            },
          ],
        },
        {
          kind: "annotation",
          annotations: [
            {
              ...orderingAnnotation,
              id: "00000000-0000-4000-8000-000000000004",
              selectedText: multiline,
              comment: undefined,
            },
          ],
        },
      ]),
    );

    assertOrder(fixture.container, false, true, body);
    const annotationItems = within(
      screen.getByRole("region", { name: "Annotations" }),
    ).getAllByRole("listitem");
    expect(annotationItems).toHaveLength(3);
    expect(annotationItems[0]?.querySelector("blockquote")?.textContent).toBe(short);
    expect(annotationItems[0]?.querySelector("p")?.textContent).toBe(orderingAnnotation.comment);
    expect(within(annotationItems[0]!).queryByRole("button")).toBeNull();
    expect(annotationItems[2]?.querySelector("p")).toBeNull();

    const firstLongQuote = annotationItems[1]!.querySelector("blockquote")!;
    const secondLongQuote = annotationItems[2]!.querySelector("blockquote")!;
    const firstPreview = firstLongQuote.textContent;
    const secondPreview = secondLongQuote.textContent;
    expect(firstPreview).toMatch(/^Start of the selection\.\n\n.+…$/);
    expect(firstPreview).not.toContain("End of the selection.");
    expect(secondPreview).toBe("Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6…");

    const disclosure = within(annotationItems[1]!).getByRole("button", {
      name: "Show more",
      expanded: false,
    });
    expect(disclosure.getAttribute("aria-controls")).toBe(firstLongQuote.id);
    expect(annotationItems[1]?.querySelector("p")?.textContent).toBe(comment);
    expect(fixture.container.querySelector('[data-slot="message-content"]')?.textContent).toBe(
      body,
    );

    await fixture.user.click(disclosure);
    expect(
      within(annotationItems[1]!).getByRole("button", { name: "Show less", expanded: true }),
    ).toBe(disclosure);
    expect(firstLongQuote.textContent).toBe(long);
    expect(secondLongQuote.textContent).toBe(secondPreview);
    expect(annotationItems[1]?.querySelector("p")?.textContent).toBe(comment);
    expect(fixture.container.querySelector('[data-slot="message-content"]')?.textContent).toBe(
      body,
    );

    await fixture.user.click(disclosure);
    expect(firstLongQuote.textContent).toBe(firstPreview);
  });

  it("uses the same composition in original history", () => {
    using fixture = renderTranscriptRendering(
      parts("Read this content", true, true).map((part) => ({ ...part, originalHistory: true })),
    );
    expect(screen.queryByText("Original history")).toBeNull();
    assertOrder(fixture.container, true, true, "Read this content");
  });

  it("suppresses truly empty human rows without suppressing submitted annotations", () => {
    using fixture = renderTranscriptRendering([
      { id: "empty", kind: "text", role: "user", text: "", status: "complete" },
      { id: "whitespace", kind: "text", role: "user", text: "   ", status: "complete" },
      ...parts("", false, true),
    ]);
    expect(fixture.container.querySelectorAll('[data-slot="transcript-item"]')).toHaveLength(1);
    assertOrder(fixture.container, false, true, "");
  });

  it("keeps each original part identity discoverable for selection and navigation", () => {
    const input = parts("Read this content", true, true);
    const grouped = groupTranscriptParts(input);
    expect(grouped).toHaveLength(1);
    expect(new Set(transcriptItemParts(grouped[0]!).map((part) => part.id))).toEqual(
      new Set(input.map((part) => part.id)),
    );
    expect(input[0]?.kind === "text" && input[0].text).toBe("Read this content");
  });
});
