import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { openCakeChat, openProjectChat } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

it("lets a turn that goes on after a restart read and change the speech settings", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  await cake.user.type(
    await screen.findByRole("combobox", { name: "Message Project Chat" }),
    "Switch my voice{Enter}",
  );
  await cake.model.nextTurn();
  // The chat need not be the one on screen when Cake comes back.
  await openCakeChat(cake);
  await screen.findByRole("combobox", { name: "Message Cake Chat" });
  await cake.restart();

  // Nobody sends a message: Cake continues the turn by itself.
  let turn = await cake.model.nextTurn();
  const run = async (command: string, input: object) => {
    turn.call("cake", { command, input }).end();
    turn = await cake.model.nextTurn();
    const result = turn.messages.findLast(({ role }) => role === "tool")?.content;
    return JSON.stringify(result).replaceAll('\\"', '"');
  };
  const selected = (voice: string | null) =>
    expect.stringContaining(`"selected":${JSON.stringify(voice)}`);
  expect(await run("settings.speech.get", {})).toEqual(selected(null));
  const zonos = "cake.zonos3/savannah";
  for (const voice of [zonos, null]) {
    expect(await run("settings.speech.update", { action: "voice", voice })).toEqual(
      selected(voice),
    );
    const saved = join(cake.folders.home, "..", "user-data", "speech-output", "voice.json");
    expect(JSON.parse(await readFile(saved, "utf8"))).toEqual({ voice });
  }
  turn.say("Done").end();
});
