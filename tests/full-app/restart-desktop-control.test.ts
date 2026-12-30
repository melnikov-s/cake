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
  const speaksWith = (voice: string) => expect.stringContaining(`"voice":{"id":"${voice}"`);
  expect(await run("settings.speech.get", {})).toEqual(speaksWith("en_us_Everly"));
  const speech = join(cake.folders.home, "..", "user-data", "speech-output");
  const saved = join(speech, "pocket-tts", "settings.json");
  for (const { voice, speaks, preferences } of [
    {
      voice: "en_gb_Maeve",
      speaks: "en_gb_Maeve",
      preferences: { speed: 1, voice: "en_gb_Maeve" },
    },
    { voice: null, speaks: "en_us_Everly", preferences: { speed: 1 } },
  ]) {
    expect(await run("settings.speech.update", { action: "voice", voice })).toEqual(
      speaksWith(speaks),
    );
    expect(JSON.parse(await readFile(saved, "utf8"))).toEqual(preferences);
  }
  turn.say("Done").end();
});
