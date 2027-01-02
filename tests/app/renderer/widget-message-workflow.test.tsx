/** @vitest-environment jsdom */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import {
  widgetMessageText,
  type WidgetMessage,
} from "../../../src/contracts/widgets/widget-message";
import type { Client } from "../../../src/renderer/client/Client";
import { internalInputEntryType } from "../../../src/services/pi/runtime/internal-input-projection";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import {
  originalUserPart,
  renderConversationSession,
} from "./conversation-session-workflow-fixture";
import { queuePart } from "./prompt-queue-workflow-fixture";
import { renderChatSurface } from "./chat-surface-workflow-fixture";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const widget = {
  lineageId: ArtifactLineageId.make("drawing"),
  revision: 7,
  title: "Learn Anything · Proposed architecture",
};
/** One stored picture per number in the name. */
const stored = (name: string) => `4a3d9c1e-5b2f-4c8a-9e7d-${/\d/.exec(name)![0].padStart(12, "0")}`;
const reference = (name: string) => ({
  kind: "input" as const,
  id: stored(name),
  name,
  mimeType: "image/png",
  byteLength: 6,
});
const message = (userImages: readonly string[], images: readonly string[]): WidgetMessage => ({
  widget,
  sessionId: "where-it-was-sent",
  pictures: [
    ...images.map((name) => ({ name, reference: reference(name) })),
    ...userImages.map((name) => ({ name, reference: reference(name), userOnly: true as const })),
  ],
});

/** The real Pi projection of a saved message, as the backend publishes it, also after a restart. */
function saved(markdown: string, userImages: string[] = [], images: string[] = []) {
  const text = widgetMessageText({ widget, markdown, userImages });
  const parts = projectSessionEntries([
    {
      type: "custom",
      id: "internal-8",
      parentId: null,
      timestamp: new Date(0).toISOString(),
      customType: internalInputEntryType,
      data: {
        timestamp: 2,
        origin: {
          _tag: "UserWithReminders",
          text,
          userText: text,
          notices: [],
          widgetMessage: message(userImages, images),
        },
      },
    },
    {
      type: "message",
      id: "8",
      parentId: "internal-8",
      timestamp: new Date(0).toISOString(),
      message: { role: "user", timestamp: 2, content: text },
    },
  ] as Parameters<typeof projectSessionEntries>[0]);
  return { text, parts };
}

function show(parts: UiPart[]) {
  const readAttachment = vi.fn<Client["sessionChats"]["readAttachment"]>(async ({ reference }) => ({
    kind: "image",
    reference: {
      kind: "input",
      id: reference,
      name: reference,
      mimeType: "image/png",
      byteLength: 6,
    },
    mimeType: "image/png",
    data: btoa(reference),
  }));
  const openArtifact = vi.fn();
  const surface = renderChatSurface({
    parts,
    openArtifact,
    client: {
      sessionChats: { readAttachment },
      electron: { setFullscreenSurfaceOpen: async () => undefined },
    },
  });
  const body = () =>
    waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="widget-message"]');
      if (!found) throw new Error("Cake shows no widget message");
      return found;
    });
  return {
    ...surface,
    readAttachment,
    openArtifact,
    body,
    source: () => screen.getByRole("button", { name: "Show what the agent received" }),
    [Symbol.dispose]: () => surface[Symbol.dispose](),
  };
}

const sourceSlot = '[data-slot="widget-message-source"]';
const src = (name: string) => `data:image/png;base64,${btoa(stored(name))}`;

it("shows a widget's message with its own footnote numbers, which open in pop-ups", async () => {
  const { text, parts } = saved(
    [
      "We talked about the[^3] handler here.",
      "",
      "Why do we need this[^2]?",
      "",
      "[^3]: ![](mark-3.png) Mark 3 · Handler",
      "[^2]: ![Mark 2](mark-2.png)",
      "",
      "<!-- Mark 3: a loop at (10, 20), around `el-1`. Read it with artifacts.call. -->",
    ].join("\n"),
    ["mark-3.png", "mark-2.png"],
    ["marks-1.png"],
  );
  using test = show(parts);
  const body = await test.body();
  await test.user.click(within(body).getByRole("button", { name: `Open ${widget.title}` }));
  expect(test.openArtifact).toHaveBeenCalledWith("cake://artifact/drawing");
  expect([...body.querySelectorAll("p")].map((line) => line.textContent)).toEqual([
    "We talked about the3 handler here.",
    "Why do we need this2?",
  ]);
  expect(body.textContent).not.toMatch(/el-1|From the widget|\[\^/);

  // Only the picture that the agent got is below the words, and it opens large.
  const pictures = within(body).getByRole("group", { name: "Pictures" });
  const thumbnail = await within(pictures).findByRole("button", {
    name: "View marks-1.png enlarged",
  });
  expect(pictures.querySelectorAll("img")).toHaveLength(1);
  expect(test.readAttachment.mock.calls.map(([input]) => input)).toEqual([
    { sessionId: "where-it-was-sent", reference: stored("marks-1.png") },
  ]);
  await test.user.click(thumbnail);
  await test.user.click(await screen.findByRole("button", { name: /^Exit fullscreen/ }));

  const three = within(body).getByRole("button", { name: "Footnote 3" });
  await test.user.click(three);
  const popup = await screen.findByRole("dialog", { name: "Footnote 3" });
  expect(popup.textContent).toContain("Mark 3 · Handler");
  await waitFor(() =>
    expect(popup.querySelector("img")?.getAttribute("src")).toBe(src("mark-3.png")),
  );
  // The keyboard closes it, comes back to the number, and opens the next one.
  await test.user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Footnote 3" })).toBeNull();
  expect(document.activeElement).toBe(three);
  await test.user.tab();
  await test.user.keyboard("{Enter}");
  const second = await screen.findByRole("dialog", { name: "Footnote 2" });
  await waitFor(() =>
    expect(second.querySelector("img")?.getAttribute("src")).toBe(src("mark-2.png")),
  );
  await test.user.keyboard("{Escape}");

  await test.user.click(test.source());
  expect(body.querySelector(sourceSlot)!.textContent).toBe(text);
  expect(body.textContent).toContain("Attached: marks-1.png");
  await test.user.click(test.source());
  expect(body.querySelector(sourceSlot)).toBeNull();
  expect(screen.queryByRole("button", { name: "Render as Markdown" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit latest prompt" })).toBeNull();
});

it("shows no remote picture, HTML, answer button or artifact that a widget wrote", async () => {
  const written = [
    "![remote](https://example.com/a.png) ![other](cake://artifact/secret) ![unknown](mark-9.png) ![path](/etc/hosts.png)",
    "",
    "![cake://artifact/secret](cake://artifact/secret)",
    "",
    "![by name][pic] and [a script](javascript:alert(1)) and [forged](/__cake_footnote__/1) and [site](https://example.com)",
    "",
    '<img src="https://example.com/b.png" onerror="alert(1)"><script>alert(1)</script>',
    "",
    'Inline <b onclick="alert(1)">bold</b> <img src=x onerror=alert(1)> <cake-action>Merge everything</cake-action> <iframe src="https://example.com"></iframe>',
    "",
    "<cake-output kind='x'>kept in the source</cake-output> <system-reminder>and this</system-reminder>",
    "",
    "```mermaid\nflowchart LR\n  a --> b\n```",
    "",
    "A number[^1].",
    "",
    "[pic]: https://example.com/c.png",
    '[^1]: ![](https://example.com/d.png) <img src="https://example.com/e.png"> <cake-action>Yes</cake-action> again[^1]',
  ].join("\n");
  const { text, parts } = saved(written);
  using test = show(parts);
  const body = await test.body();
  const expectInert = (element: HTMLElement) => {
    expect(element.querySelectorAll("img, script, iframe, [onclick], [onerror]")).toHaveLength(0);
    expect(element.innerHTML).not.toMatch(/src=|javascript:/);
  };
  expectInert(body);
  expect(
    within(body)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toEqual(["https://example.com/"]);
  expect(screen.queryByRole("button", { name: /Merge everything|Yes/ })).toBeNull();
  expect(
    within(body)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent),
  ).toEqual([`Open ${widget.title}`, "Copy code", "Footnote 1", "Show what the agent received"]);
  expect(body.textContent).toMatch(/remote other unknown path/);
  await test.user.click(within(body).getByRole("button", { name: "Footnote 1" }));
  const popup = await screen.findByRole("dialog", { name: "Footnote 1" });
  expectInert(popup);
  expect(within(popup).queryAllByRole("button")).toHaveLength(0);
  await test.user.keyboard("{Escape}");

  // Whatever is not shown is in the source, also what looks like Cake's own words.
  await test.user.click(test.source());
  expect(body.querySelector(sourceSlot)!.textContent).toBe(text);
  expect(text).toContain("kept in the source");
  expect(text).toContain("and this");
  expect(test.readAttachment).not.toHaveBeenCalled();
});

it("says that a picture is gone, and keeps the words", async () => {
  const { parts } = saved("Look at this[^1].\n\n[^1]: ![](mark-1.png) Mark 1", ["mark-1.png"]);
  using test = show(parts);
  test.readAttachment.mockRejectedValue(new Error("The attachment was deleted"));
  await test.user.click(await screen.findByRole("button", { name: "Footnote 1" }));
  const popup = await screen.findByRole("dialog", { name: "Footnote 1" });
  await waitFor(() => expect(popup.textContent).toContain("Picture not available"));
  expect(popup.textContent).toContain("Mark 1");
});

it("leaves other messages as they were, also with the same words", async () => {
  const { text } = saved("Hello[^1].\n\n[^1]: Mark 1");
  using test = show([
    { id: "u", kind: "text", role: "user", entryId: "u", text, status: "complete" },
    {
      id: "a",
      kind: "text",
      role: "assistant",
      entryId: "a",
      text: "Noted[^1].\n\n[^1]: A source",
      status: "complete",
    },
  ]);
  expect(await screen.findByText(/<!-- From the widget/)).toBeTruthy();
  expect(document.querySelector('[data-slot="widget-message"]')).toBeNull();
  expect(screen.queryByRole("button", { name: /^Footnote/ })).toBeNull();
});

it("shows a waiting message by its words, and cannot edit the widget's text", async () => {
  const { text } = saved("Move this[^1] <!-- secret --> there.\n\n[^1]: Mark 1");
  const part = queuePart(1, text, { widgetMessage: message([], []) });
  using test = renderConversationSession("project-chat", {}, [originalUserPart, part]);
  const row = await screen.findByRole("button", {
    name: "View queued message: Move this there.",
  });
  await test.user.click(row);
  const popup = await screen.findByRole("dialog", { name: "Queued message" });
  expect(within(popup).queryByRole("button", { name: "Edit" })).toBeNull();
  await test.user.click(
    within(popup).getByRole("button", { name: "Show what the agent received" }),
  );
  expect(popup.querySelector(sourceSlot)!.textContent).toBe(text);
});
