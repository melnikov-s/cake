import { rm } from "node:fs/promises";
import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { composer, inSession, openSession, saveOldSession, shows } from "./harness/memory";
import { newSession, openCakeChat, openProjectChat, openSettings } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

it("resumes the selected Project Chat, individual session and intentional Global Chat across quits", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await cake.user.type(await composer("Message Project Chat"), "Project draft");
  await cake.restart();
  expect(await composer("Message Project Chat")).toHaveProperty("value", "Project draft");

  await cake.user.type(await newSession(cake), "Unsent session draft");
  await cake.restart();
  expect(await composer("Message")).toHaveProperty("value", "Unsent session draft");
  await cake.user.clear(await composer("Message"));
  await inSession(cake, "Which session?", "This exact session.");
  await openSettings(cake);
  await cake.restart();
  await shows("This exact session.");
  await inSession(cake, "Continue here", "Still here.");
  await shows("This exact session.");

  await openCakeChat(cake);
  await composer("Message Cake Chat");
  await cake.restart();
  expect(await composer("Message Cake Chat")).toHaveProperty("value", "");
  expect(screen.queryByText("Still here.")).toBeNull();
});

it("falls back to Global Chat when the selected session disappeared while closed", async () => {
  let path = "";
  const cake = await startCake({
    files: async (folders) => {
      path = saveOldSession(folders, "Removed session", [
        "Question",
        "Deleted reply",
      ]).getSessionFile()!;
    },
  });
  await openSession(cake, "Removed session", "Deleted reply");
  await cake.restart(() => rm(path));
  expect(await composer("Message Cake Chat")).toHaveProperty("value", "");
  expect(screen.queryByText("Deleted reply")).toBeNull();
});
