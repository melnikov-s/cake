/** @vitest-environment jsdom */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type {
  Annotation,
  Attachment,
  UiPart,
} from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import {
  originalUserPart,
  renderConversationSession,
} from "./conversation-session-workflow-fixture";
import { queuePart } from "./prompt-queue-workflow-fixture";

afterEach(cleanup);

const question = "Should I build that?";
const offer: UiPart = {
  id: "offer-text",
  entryId: "offer",
  kind: "text",
  role: "assistant",
  text: `The export stops at a row without a price. ${question} <cake-action>Build it</cake-action>`,
  status: "complete",
};
const queued = { steering: [], followUp: [] };

function open(waiting: UiPart[] = [], transcript: UiPart[] = [originalUserPart, offer]) {
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async (input) =>
    TurnId.make(input.clientId!),
  );
  const updateQueuedMessage = vi.fn<Client["sessionChats"]["updateQueuedMessage"]>(
    async () => queued,
  );
  const removeQueuedMessage = vi.fn<Client["sessionChats"]["removeQueuedMessage"]>(
    async () => queued,
  );
  const reorderQueuedMessage = vi.fn<Client["sessionChats"]["reorderQueuedMessage"]>(
    async () => queued,
  );
  const steerQueuedMessage = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>(
    async () => queued,
  );
  const view = renderConversationSession(
    "project-chat",
    {
      sessionChats: {
        prompt,
        updateQueuedMessage,
        removeQueuedMessage,
        reorderQueuedMessage,
        steerQueuedMessage,
      },
    },
    [...transcript, ...waiting],
  );
  return {
    ...view,
    prompt,
    updateQueuedMessage,
    removeQueuedMessage,
    reorderQueuedMessage,
    steerQueuedMessage,
    /** The queue that the agent's runtime reports for what was sent. */
    admit(...others: UiPart[]) {
      const input = prompt.mock.calls[0]![0];
      const row = queuePart(1, input.text, {
        turnId: input.clientId,
        attachments: input.attachments,
      });
      view.publish({ parts: [...transcript, row, ...others] });
      return row;
    },
    [Symbol.dispose]: () => view[Symbol.dispose](),
  };
}

const queue = () => within(screen.getByRole("list", { name: "Queued prompts" }));
const row = (label: string) =>
  within(
    queue()
      .getByRole("button", { name: `View queued message: ${label}` })
      .closest<HTMLElement>('[role="listitem"]')!,
  );
const button = (name: string) => queue().getByRole("button", { name });

const note = (comment?: string): Omit<Annotation, "id"> => ({
  messageId: "offer-text",
  entryId: "offer",
  selectedText: "a row without a price",
  startOffset: 20,
  endOffset: 41,
  contextBefore: "The export stops at ",
  contextAfter: ".",
  ...(comment === undefined ? null : { comment }),
});
const annotation = (...comments: (string | undefined)[]): Attachment => ({
  kind: "annotation",
  annotations: comments.map((comment, index) => ({
    ...note(comment),
    id: `30000000-0000-4000-8000-00000000000${index}`,
  })),
});
const file: Attachment = { kind: "file", name: "report.pdf", path: "/tmp/report.pdf" };

describe("a clicked answer that waits in the queue", () => {
  it("shows its label while it is sent and after the runtime queued it", async () => {
    using view = open();
    await view.user.click(await screen.findByRole("button", { name: "Build it" }));
    expect(row("Build it").getByRole("status").textContent).toBe("Queueing…");
    expect(queue().queryByRole("button", { name: /attachment/ })).toBeNull();
    await waitFor(() => expect(view.prompt).toHaveBeenCalledOnce());
    expect(view.prompt.mock.calls[0]![0]).toMatchObject({
      text: "",
      attachments: [
        { kind: "annotation", annotations: [{ selectedText: question, comment: "Build it" }] },
      ],
    });

    view.admit();
    expect(queue().getAllByRole("listitem")).toHaveLength(1);
    expect(row("Build it").queryByRole("status")).toBeNull();
    expect(queue().queryByRole("button", { name: /attachment/ })).toBeNull();

    await view.user.click(button("View queued message: Build it"));
    const popup = within(screen.getByRole("dialog", { name: "Queued message" }));
    popup.getByText(question);
    popup.getByText("Build it");
    expect(popup.queryByText(/attachment/)).toBeNull();
  });

  it("can be moved, edited, steered and canceled", async () => {
    using view = open();
    await view.user.click(await screen.findByRole("button", { name: "Build it" }));
    await waitFor(() => expect(view.prompt).toHaveBeenCalledOnce());
    const waiting = view.admit(queuePart(2, "Then the tests"));
    // A permanent chat knows a queued message by its input.
    const target = { sessionId: view.sessionId, partId: waiting.queuedInput!.turnId };

    await view.user.click(button("Move down: Build it"));
    expect(view.reorderQueuedMessage.mock.calls[0]![0]).toEqual({
      sessionId: view.sessionId,
      itemId: waiting.queuedInput!.itemId,
      position: 2,
    });

    await view.user.click(button("Edit queued prompt: Build it"));
    const popup = within(screen.getByRole("dialog", { name: "Queued message" }));
    popup.getByText("Build it");
    const editor = popup.getByRole<HTMLTextAreaElement>("textbox");
    expect(editor.value).toBe("");
    await view.user.type(editor, "Today");
    await view.user.click(popup.getByRole("button", { name: "Save" }));
    // The runtime keeps the attachments of a message whose text changes.
    expect(view.updateQueuedMessage.mock.calls[0]![0]).toEqual({ ...target, text: "Today" });
    await view.user.click(popup.getByRole("button", { name: "Close queued message" }));

    await view.user.click(button("Send now as steering: Build it"));
    expect(view.steerQueuedMessage.mock.calls[0]![0]).toEqual(target);
    await view.user.click(button("Cancel queued message: Build it"));
    expect(view.removeQueuedMessage.mock.calls[0]![0]).toEqual(target);
    expect(view.prompt).toHaveBeenCalledOnce();
  });

  it("keeps its label after a restart, before the question is loaded", () => {
    using _view = open([queuePart(1, "", { attachments: [annotation("Build it")] })], []);
    row("Build it");
    expect(queue().queryByRole("button", { name: /attachment/ })).toBeNull();
  });
});

it("titles a sent annotation with its comment, and several with the first and how many follow", async () => {
  using view = open();
  act(() => {
    view.composer.draftStore.annotationDraft.add(note("Skip these rows"));
    view.composer.draftStore.annotationDraft.add(note());
    view.composer.draftStore.annotationDraft.add(note("List them at the end"));
    view.composer.draftStore.annotationDraft.add(note("In red"));
  });
  await view.user.click(screen.getByRole("button", { name: "Send" }));
  row("Skip these rows +2 more");
  await waitFor(() => expect(view.prompt).toHaveBeenCalledOnce());
  view.admit(queuePart(2, "", { attachments: [annotation("Only this")] }));
  row("Only this");
  expect(queue().queryByRole("button", { name: /attachment/ })).toBeNull();

  await view.user.click(button("View queued message: Skip these rows +2 more"));
  const popup = within(screen.getByRole("dialog", { name: "Queued message" }));
  expect(popup.getAllByRole("listitem")).toHaveLength(4);
  popup.getByText("In red");
});

it("titles files by name and still shows them as attachments", async () => {
  using view = open();
  act(() => void view.composer.draftStore.appendAttachments([file]));
  await view.user.click(screen.getByRole("button", { name: "Send" }));
  row("report.pdf").getByRole("button", { name: "View 1 attachment" });
  await waitFor(() => expect(view.prompt).toHaveBeenCalledOnce());
  expect(view.prompt.mock.calls[0]![0]).toMatchObject({ text: "", attachments: [file] });

  view.admit(
    queuePart(2, "", { attachments: [file, { ...file, name: "notes.txt" }] }),
    queuePart(3, "", { attachments: [{ ...file, name: "" }] }),
    queuePart(4, "", { attachments: [file, annotation("Compare with this")] }),
    queuePart(5, "Read both", { attachments: [file, annotation("Compare with this")] }),
  );
  row("report.pdf").getByRole("button", { name: "View 1 attachment" });
  row("report.pdf +1 more").getByRole("button", { name: "View 2 attachments" });
  row("1 attachment").getByRole("button", { name: "View 1 attachment" });
  // The title already says the comment, so only the file is left to show.
  row("Compare with this").getByRole("button", { name: "View 1 attachment" });
  row("Read both").getByRole("button", { name: "View 2 attachments" });
});
