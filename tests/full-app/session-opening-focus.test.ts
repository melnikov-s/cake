import { screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import { newSession, openCakeChat, openProjectChat, showSessions } from "./harness/navigation";
import { type RunningCake, startCake } from "./harness/start-cake";

const messageBox = () => screen.findByRole("combobox", { name: "Message" });

/** Leaves one saved session in the list and its Project Chat on screen, so the list stays the same. */
async function savedSession({ loaded }: { loaded: boolean }) {
  const cake = await startCake();
  await cake.user.type(await newSession(cake), "Saved words{Enter}");
  (await cake.model.nextTurn()).say("Saved answer").end();
  await screen.findByText("Saved answer");
  await openProjectChat(cake);
  await screen.findByRole("combobox", { name: "Message Project Chat" });
  if (!loaded) await cake.restart();
  return cake;
}

async function chooseSavedSession(cake: RunningCake) {
  const sessions = await showSessions(cake);
  await cake.user.click(await sessions.findByRole("button", { name: /^Saved words/ }));
  return sessions;
}

/** Cake can ask for focus until the session is open and two frames have passed. */
function watchOpening() {
  performance.mark("cake.session-switch.enabled");
  onTestFinished(() => {
    performance.clearMarks("cake.session-switch.enabled");
    performance.clearMarks("cake.session-switch");
  });
  return async () => {
    await waitFor(() =>
      expect(
        performance
          .getEntriesByName("cake.session-switch")
          .map((entry) => (entry as PerformanceMark).detail.phase),
      ).toContain("finished"),
    );
    await messageBox();
    for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
  };
}

it.each([{ loaded: true }, { loaded: false }])(
  "leaves focus on the control used while a session opens (loaded: $loaded)",
  async ({ loaded }) => {
    const cake = await savedSession({ loaded });
    const opened = watchOpening();
    const sessions = await chooseSavedSession(cake);
    const control = loaded
      ? sessions.getByRole("searchbox", { name: "Search sessions" })
      : screen.getByRole("button", { name: "Settings" });
    control.focus();
    await opened();
    expect(document.activeElement).toBe(control);
  },
);

it("focuses the message box of an opened session when focus stayed on its row", async () => {
  const cake = await savedSession({ loaded: false });
  await chooseSavedSession(cake);
  const unloaded = await messageBox();
  await waitFor(() => expect(document.activeElement).toBe(unloaded));

  await openProjectChat(cake);
  await screen.findByRole("combobox", { name: "Message Project Chat" });
  await chooseSavedSession(cake);
  const loaded = await messageBox();
  await waitFor(() => expect(document.activeElement).toBe(loaded));
});

it("focuses the message box of another chat chosen while a session opens", async () => {
  const cake = await savedSession({ loaded: false });
  await chooseSavedSession(cake);
  await openCakeChat(cake);
  const cakeChat = await screen.findByRole("combobox", { name: "Message Cake Chat" });
  await waitFor(() => expect(document.activeElement).toBe(cakeChat));
});
