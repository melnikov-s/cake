import { screen, waitFor, within } from "@testing-library/react";
import type { RunningCake } from "./start-cake";

const rail = () =>
  within(screen.getByRole("navigation", { name: "Projects and global utilities" }));

export const openSettings = ({ user }: RunningCake) =>
  user.click(rail().getByRole("button", { name: "Settings" }));

export const openCakeChat = ({ user }: RunningCake) =>
  user.click(rail().getByRole("button", { name: "Open Cake Chat" }));

export const openProjectChat = async ({ user }: RunningCake, project = "project") =>
  user.click(await rail().findByRole("button", { name: `Open Project Chat for ${project}` }));

/** Starts an unsent session through the picker in the rail. */
export async function newSession({ user }: RunningCake, project = "project") {
  await user.click(rail().getByRole("button", { name: "New session" }));
  const dialog = within(await screen.findByRole("dialog", { name: "New session" }));
  await user.click(await dialog.findByRole("option", { name: new RegExp(`^${project}\\b`) }));
  return screen.findByRole("combobox", { name: "Message" });
}

/** Shows one of the two lists beside the chat and returns queries limited to it. */
async function showWorkspace({ user }: RunningCake, name: RegExp) {
  const workspace = () => within(screen.getByRole("complementary", { name: "Workspace" }));
  if (!screen.queryByRole("complementary", { name: "Workspace" }))
    await user.click(screen.getByRole("button", { name: "Open Workspace" }));
  // One button for every width, of which CSS shows one.
  const tab = () => workspace().getAllByRole("button", { name })[0]!;
  if (tab().getAttribute("aria-pressed") !== "true") await user.click(tab());
  await waitFor(() => {
    if (tab().getAttribute("aria-pressed") !== "true") throw new Error(`${name} did not open`);
  });
  return workspace();
}
export const showTodos = (cake: RunningCake) => showWorkspace(cake, /^To-dos\b/);
export const showSessions = (cake: RunningCake) =>
  showWorkspace(cake, /^(?:Project|All) Sessions,/);

/** Picks a model in an open model picker. It lists hundreds, so search first as a user does. */
export async function chooseModel({ user }: RunningCake, name: string) {
  await user.type(await screen.findByLabelText("Search presets and models"), name);
  await user.click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));
  await user.click(screen.getByRole("button", { name: "Apply" }));
}
