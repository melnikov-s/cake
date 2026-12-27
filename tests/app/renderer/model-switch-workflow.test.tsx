/** @vitest-environment jsdom */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "../../../src/renderer/client/Client";
import {
  originalUserPart,
  renderConversationSession,
} from "./conversation-session-workflow-fixture";

type SetModel = Client["sessionChats"]["setModel"];
const dialog = () => screen.queryByRole("alertdialog");
const answer = (name: string) => within(dialog()!).getByRole("button", { name });
afterEach(cleanup);

/** The backend, while an agent and a command run. */
const setModel = () =>
  vi.fn<SetModel>(async ({ stopWork }) =>
    stopWork ? undefined : { agents: true, commands: true },
  );
async function choose(fixture: ReturnType<typeof renderConversationSession>) {
  await fixture.user.type(
    screen.getByRole("combobox", { name: fixture.inputLabel }),
    "/model openai/gpt-5",
  );
  await fixture.user.click(screen.getByRole("button", { name: "Send" }));
}

describe.each(["project-chat", "cake-chat"] as const)("switching the model in a %s", (profile) => {
  it("says what stops, and keeps the model until the user confirms", async () => {
    const change = setModel();
    using fixture = renderConversationSession(profile, { sessionChats: { setModel: change } }, [
      originalUserPart,
    ]);
    fixture.publish({ streaming: false });
    await choose(fixture);
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(dialog()!.textContent).toContain("background agents and background commands");
    // A second Enter must not stop the work.
    expect(document.activeElement).toBe(answer("Keep current model"));
    await fixture.user.keyboard("{Enter}");
    expect(dialog()).toBeNull();
    expect(change).toHaveBeenCalledTimes(1);

    await choose(fixture);
    await waitFor(() => expect(dialog()).not.toBeNull());
    await fixture.user.keyboard("{Escape}");
    expect(dialog()).toBeNull();
    expect(change).toHaveBeenCalledTimes(2);

    await choose(fixture);
    await waitFor(() => expect(dialog()).not.toBeNull());
    await fixture.user.click(answer("Change model"));
    await waitFor(() => expect(change).toHaveBeenCalledTimes(4));
    expect(dialog()).toBeNull();
    expect(change.mock.lastCall?.[0]).toEqual({
      sessionId: fixture.sessionId,
      provider: "openai",
      modelId: "gpt-5",
      stopWork: true,
    });
  });

  it("switches without asking when nothing would stop", async () => {
    const change = vi.fn<SetModel>(async () => undefined);
    using fixture = renderConversationSession(profile, { sessionChats: { setModel: change } }, [
      originalUserPart,
    ]);
    fixture.publish({ streaming: false });
    await choose(fixture);
    await waitFor(() => expect(change).toHaveBeenCalledOnce());
    expect(change.mock.lastCall?.[0]).not.toHaveProperty("stopWork");
    expect(dialog()).toBeNull();
  });
});
