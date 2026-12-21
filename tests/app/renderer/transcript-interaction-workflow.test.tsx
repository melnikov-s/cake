/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { renderTranscriptFinish, transcriptFinishSessionId } from "./transcript-finish-fixture";
import { messageHeadings } from "./message-queries";

const userMessage = {
  id: "saved-user",
  entryId: "user-entry",
  kind: "text",
  role: "user",
  text: "# Saved heading",
  status: "complete",
} satisfies Extract<UiPart, { kind: "text" }>;

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const headings = () => messageHeadings("Saved heading");
const markdownToggle = () => screen.getByRole("button", { name: "Render as Markdown" });
const plainToggle = () => screen.getByRole("button", { name: "Render as plain text" });

afterEach(cleanup);

describe("Transcript formatting workflow", () => {
  it("holds an optimistic edit through stale snapshots, yields to authority, and restores failed formatting for retry", async () => {
    const pendingSave = deferred();
    const failedSave = deferred();
    const save = vi
      .fn<Client["sessionChats"]["setUserMessageMarkdown"]>()
      .mockReturnValueOnce(pendingSave.promise)
      .mockReturnValueOnce(failedSave.promise)
      .mockResolvedValue(undefined);
    using fixture = renderTranscriptFinish([userMessage], {
      client: { sessionChats: { setUserMessageMarkdown: save } },
    });

    expect(headings()).toEqual([]);
    expect(screen.getByText("# Saved heading")).toBeDefined();
    await fixture.user.click(markdownToggle());
    expect(headings()).toHaveLength(1);
    expect(plainToggle()).toHaveProperty("disabled", true);
    expect(save).toHaveBeenCalledExactlyOnceWith(
      { sessionId: transcriptFinishSessionId, entryId: "user-entry", renderAsMarkdown: true },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    // An unrelated authority snapshot still carries the old presentation.
    fixture.publish([userMessage]);
    expect(headings()).toHaveLength(1);
    await act(async () => {
      pendingSave.resolve();
      await pendingSave.promise;
    });
    await waitFor(() => expect(plainToggle()).toHaveProperty("disabled", false));
    expect(headings()).toHaveLength(1);

    fixture.publish([{ ...userMessage, renderAs: "markdown" }]);
    expect(headings()).toHaveLength(1);
    // Once authority has caught up, a later authority edit must take precedence
    // over the old optimistic preference (for example, from another window).
    fixture.publish([userMessage]);
    expect(headings()).toEqual([]);
    expect(screen.getByText("# Saved heading")).toBeDefined();

    await fixture.user.click(markdownToggle());
    expect(headings()).toHaveLength(1);
    expect(plainToggle()).toHaveProperty("disabled", true);
    await act(async () => {
      failedSave.reject(new Error("Formatting service unavailable"));
      await failedSave.promise.catch(() => undefined);
    });
    expect(await screen.findByText("Formatting service unavailable")).toBeDefined();
    expect(screen.getByText("Could not change message formatting")).toBeDefined();
    expect(headings()).toEqual([]);
    expect(markdownToggle()).toHaveProperty("disabled", false);

    await fixture.user.click(markdownToggle());
    await waitFor(() => expect(plainToggle()).toHaveProperty("disabled", false));
    expect(headings()).toHaveLength(1);
    expect(screen.queryByText("Formatting service unavailable")).toBeNull();
    expect(save).toHaveBeenCalledTimes(3);
    expect(save).toHaveBeenLastCalledWith(
      { sessionId: transcriptFinishSessionId, entryId: "user-entry", renderAsMarkdown: true },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
});
