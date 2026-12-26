/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import {
  commentSelection,
  preparedAnnotations,
  renderAnnotationComment,
} from "./annotation-comment-workflow-fixture";

const accepted: Awaited<ReturnType<Client["discussionSessions"]["start"]>> = {
  turnId: TurnId.make("10000000-0000-4000-8000-000000000001"),
  thread: {
    id: "annotation-thread",
    parentSessionId: "parent-1",
    sidecarSessionId: "annotation-sidecar",
    workingDirectory: "/project",
    anchor: {
      path: "session:parent-1/message/assistant-1",
      view: "message",
      start: { diffLine: 0 },
      end: { diffLine: 0 },
      selectedText: commentSelection.selectedText,
      contextBefore: commentSelection.contextBefore,
      contextAfter: commentSelection.contextAfter,
      startOffset: commentSelection.startOffset,
      endOffset: commentSelection.endOffset,
      messageId: commentSelection.messageId,
      entryId: commentSelection.entryId,
      diff: "",
    },
    parts: [],
    status: "open",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
};

afterEach(cleanup);

// Real prepared comment Chat -> Reviews -> typed service. These establish
// rendered draft/payload behavior, not native Markdown selection, annotation
// placement, popover geometry or focus. Selection handoff and message/artifact
// anchors with ordinary text are already covered by side-chat-workflow.test.tsx.
describe("Annotation-only selection comment workflow", () => {
  it("removes a note and sends only the remaining annotation, clearing it after acceptance", async () => {
    let accept!: (value: typeof accepted) => void;
    const admission = new Promise<typeof accepted>((resolve) => (accept = resolve));
    const start = vi.fn<Client["discussionSessions"]["start"]>(() => admission);
    using fixture = renderAnnotationComment(start);
    expect(screen.getByRole("combobox", { name: "Message about selected text" })).toHaveProperty(
      "value",
      "",
    );
    await fixture.user.click(screen.getByRole("button", { name: "View 2 annotations" }));
    expect(screen.getByText("Go deeper")).toBeDefined();
    expect(screen.getByText("Remove this note")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Remove annotation 2" }));
    expect(screen.queryByText("Remove this note")).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "View 1 annotation" }));
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false);
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith(
        {
          parentSessionId: "parent-1",
          workingDirectory: "/project",
          anchor: accepted.thread.anchor,
          text: "",
          annotations: [
            expect.objectContaining({ ...preparedAnnotations[0], id: expect.any(String) }),
          ],
          clientId: expect.any(String),
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(fixture.comments.annotationDraft.annotations).toHaveLength(0);
    const sent = within(screen.getByLabelText("Conversation")).getByRole("region", {
      name: "Annotations",
    });
    expect(within(sent).getByText("Go deeper")).toBeDefined();
    expect(within(sent).queryByText("Remove this note")).toBeNull();
    await act(async () => {
      accept(accepted);
      await admission;
    });
    expect(fixture.comments.annotationDraft.annotations).toHaveLength(0);
  });

  it("preserves annotations after a failed creation and clears them on retry", async () => {
    const start = vi
      .fn<Client["discussionSessions"]["start"]>()
      .mockRejectedValueOnce(new Error("Discussion service unavailable"))
      .mockResolvedValueOnce(accepted);
    using fixture = renderAnnotationComment(start);
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Discussion service unavailable")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "View 2 annotations" }));
    expect(screen.getByText("Go deeper")).toBeDefined();
    expect(screen.getByText("Remove this note")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "View 2 annotations" }));
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start.mock.calls[1]?.[0]).toEqual({
      ...start.mock.calls[0]![0],
      clientId: expect.any(String),
    });
    expect(start.mock.calls[1]?.[0].annotations).toEqual(
      preparedAnnotations.map((annotation) => expect.objectContaining(annotation)),
    );
    expect(fixture.comments.annotationDraft.annotations).toHaveLength(0);
    expect(screen.queryByText("Discussion service unavailable")).toBeNull();
  });

  it("clears and projects before blocked thread creation; a rejection returns the comment below a newer draft and restores notes", async () => {
    let reject!: (error: Error) => void;
    const admission = new Promise<typeof accepted>((_resolve, fail) => {
      reject = fail;
    });
    const start = vi.fn<Client["discussionSessions"]["start"]>(() => admission);
    using fixture = renderAnnotationComment(start);
    const input = screen.getByRole<HTMLTextAreaElement>("combobox", {
      name: "Message about selected text",
    });
    await fixture.user.type(input, "First comment{Enter}");
    expect(input.value).toBe("");
    expect(screen.getAllByText("First comment", { exact: true })).toHaveLength(1);
    expect(fixture.comments.annotationDraft.annotations).toHaveLength(0);
    const sent = within(screen.getByLabelText("Conversation")).getByRole("region", {
      name: "Annotations",
    });
    expect(within(sent).getByText("Go deeper")).toBeDefined();
    expect(within(sent).getByText("Remove this note")).toBeDefined();
    await fixture.user.type(input, "Newer comment");
    await act(async () => {
      reject(new Error("Creation rejected"));
      await admission.catch(() => undefined);
    });
    expect(screen.getByText("Creation rejected")).toBeDefined();
    expect(input.value).toBe("Newer comment\n\nFirst comment");
    expect(fixture.comments.annotationDraft.annotations).toHaveLength(2);
    expect(within(screen.getByLabelText("Conversation")).queryByText("First comment")).toBeNull();
  });

  it("retires pending content when another selection replaces the draft, ignoring a late failure", async () => {
    let reject!: (error: Error) => void;
    const admission = new Promise<typeof accepted>((_resolve, fail) => {
      reject = fail;
    });
    using fixture = renderAnnotationComment(() => admission);
    const input = screen.getByRole<HTMLTextAreaElement>("combobox", {
      name: "Message about selected text",
    });
    await fixture.user.type(input, "Old comment{Enter}");
    const previous = fixture.comments.draftSubmission;
    act(() =>
      fixture.comments.prepareDraft({
        ...commentSelection,
        messageId: "other",
        selectedText: "Other selection",
      }),
    );
    expect(previous.signal.aborted).toBe(true);
    expect(screen.queryByText("Old comment", { exact: true })).toBeNull();
    await act(async () => {
      reject(new Error("Late failure"));
      await admission.catch(() => undefined);
    });
    expect(input.value).toBe("");
    expect(fixture.comments.annotationDraft.annotations).toHaveLength(0);
  });

  it("disables an empty comment after its last annotation is removed", async () => {
    const start = vi.fn<Client["discussionSessions"]["start"]>();
    using fixture = renderAnnotationComment(start);
    await fixture.user.click(screen.getByRole("button", { name: "View 2 annotations" }));
    await fixture.user.click(screen.getByRole("button", { name: "Remove annotation 2" }));
    await fixture.user.click(screen.getByRole("button", { name: "Remove annotation 1" }));
    expect(screen.queryByRole("button", { name: /^View \d+ annotations?$/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    expect(start).not.toHaveBeenCalled();
  });
});
