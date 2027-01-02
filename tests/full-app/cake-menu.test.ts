import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { cakeMenuLabels } from "../../src/contracts/desktop/cake-menu";
import { BrowserWindow, chooseFromMenuBar } from "./harness/electron";
import { type RunningCake, startCake } from "./harness/start-cake";

const leftBar = () => screen.queryByRole("navigation", { name: "Projects and global utilities" });
const labels = Object.values(cakeMenuLabels);
const pageTitles: Record<string, string> = {
  Settings: cakeMenuLabels.settings,
  "All artifacts": cakeMenuLabels.artifacts,
  Usage: cakeMenuLabels["plan-usage"],
};

/** Automations opens as a tab of the Workspace, beside the conversation. */
const automationsTabOpen = () =>
  screen.queryByRole("button", { name: /^Automations/, pressed: true }) !== null;

/** Which item's page, dialog or tab the user sees. */
function shown() {
  for (const label of [cakeMenuLabels["activity-history"], cakeMenuLabels["browser-sharing"]])
    if (screen.queryByRole("dialog", { name: label })) return label;
  const title = document.querySelector('[data-slot="workspace-header"] strong')?.textContent;
  if (title && pageTitles[title]) return pageTitles[title];
  return automationsTabOpen() ? cakeMenuLabels.automations : undefined;
}
const shows = (label: string | undefined) => waitFor(() => expect(shown()).toBe(label));

async function closeWindow() {
  const [window] = BrowserWindow.all;
  window!.close();
  await waitFor(() => expect(BrowserWindow.all.size).toBe(0));
}

const clickInLeftBar = async ({ user }: RunningCake, label: string) => {
  await waitFor(() => expect(leftBar()).not.toBeNull());
  // The sharing button's name also has its status.
  await user.click(within(leftBar()!).getByRole("button", { name: new RegExp(`^${label}`) }));
};

async function leave({ user }: RunningCake) {
  const back = screen.queryByRole("button", { name: /^(Back to chat|Close Activity history)$/ });
  if (back) await user.click(back);
  else if (shown() === cakeMenuLabels.automations)
    await user.click(screen.getByRole("button", { name: /^To-dos/, pressed: false }));
  else fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await shows(undefined);
}

it("opens from the Cake menu what the left bar opens", async () => {
  const cake = await startCake();
  for (const label of labels) {
    // The left bar has no button for the Automations tab.
    if (label !== cakeMenuLabels.automations) {
      await clickInLeftBar(cake, label);
      await shows(label);
      await leave(cake);
    }
    chooseFromMenuBar("Cake", label);
    await shows(label);
    await leave(cake);
  }
  // The menu bar stays usable whatever covers the window.
  for (const label of [...labels, ...labels.toReversed()]) {
    chooseFromMenuBar("Cake", label);
    await shows(label);
  }
  // The sharing popover does not come back with the left bar.
  chooseFromMenuBar("Cake", cakeMenuLabels["browser-sharing"]);
  await shows(cakeMenuLabels["browser-sharing"]);
  fireEvent.keyDown(document.body, { key: ",", code: "Comma", ctrlKey: true });
  await shows(cakeMenuLabels.settings);
  await cake.user.click(screen.getByRole("button", { name: "Back to chat" }));
  await waitFor(() => expect(leftBar()).not.toBeNull());
  // The tab chosen above is still open beside the chat.
  await shows(cakeMenuLabels.automations);
});

it("opens a window first when the Cake menu is used without one", async () => {
  await startCake();
  for (const label of labels) {
    await closeWindow();
    chooseFromMenuBar("Cake", label);
    expect(BrowserWindow.all.size).toBe(1);
    await shows(label);
  }
});

it("handles the Settings shortcut in the window, so that the menu does not repeat it", async () => {
  await startCake();
  const press = (repeat = false) =>
    fireEvent.keyDown(document.body, { key: ",", code: "Comma", ctrlKey: true, repeat });
  // False means that the window handled it. macOS offers the menu only what is left.
  expect(press()).toBe(false);
  await shows(cakeMenuLabels.settings);
  expect(press(true)).toBe(false);
  await shows(cakeMenuLabels.settings);
  expect(press()).toBe(false);
  expect(press(true)).toBe(false);
  await waitFor(() => expect(shown()).toBeUndefined());
});
