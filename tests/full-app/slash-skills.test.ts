import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { installFakeClaude } from "../helpers/fakeClaude";
import { newSession, openProjectChat } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

const presetId = "10000000-0000-4000-8000-0000000000c1";
const body = "Name the harbour before the hotel.";

/** Cake with a skill that only Cake tells Claude about: Claude Code reads another folder. */
async function startWithSkill(agent: "Claude" | "Pi") {
  let fake: ReturnType<typeof installFakeClaude> | undefined;
  const cake = await startCake({
    files: async ({ home, state }) => {
      const skill = join(dirname(home), ".agents", "skills", "trip-notes");
      await mkdir(skill, { recursive: true });
      await writeFile(
        join(skill, "SKILL.md"),
        `---\nname: trip-notes\ndescription: "Writes trip notes: short ones"\n---\n${body}\n`,
      );
      if (agent === "Pi") return;
      await mkdir(state, { recursive: true });
      await writeFile(
        join(state, "builtin-integrations.json"),
        JSON.stringify({ version: 1, enabled: ["cake.claude"] }),
      );
      fake = installFakeClaude(home);
      // Restored with the rest of the environment when the test finishes.
      Object.assign(process.env, fake.env);
    },
    ...(agent === "Pi"
      ? null
      : {
          state: () => ({
            modelPresets: [
              {
                id: presetId,
                name: "Claude",
                integration: "cake.claude",
                provider: "claude",
                modelId: "default",
                thinkingLevel: "off",
                fastMode: false,
              },
            ],
            defaultModelPresetId: presetId,
          }),
        }),
  });
  const { user } = cake;
  const field = () => screen.getByRole("combobox", { name: /^Message/ });
  return {
    cake,
    user,
    field,
    /** Waits until the open menu offers a command. An agent can take a moment to list its own. */
    async offers(...names: string[]) {
      await user.clear(field());
      await user.type(field(), "/");
      await waitFor(() => {
        const shown = screen
          .queryAllByRole("option")
          .map((option) => option.querySelector("code")?.textContent?.split(" ")[0]);
        expect(shown).toEqual(expect.arrayContaining(names.map((name) => `/${name}`)));
      });
      await user.clear(field());
    },
    /** All that the agent was given for the message just sent, once its reply is there. */
    async given() {
      if (fake) {
        await screen.findByText(/^Echo:/);
        return JSON.stringify(fake.log().findLast(({ event }) => event === "answering"));
      }
      const turn = await cake.model.nextTurn();
      turn.say("Noted.").end();
      await screen.findByText("Noted.");
      return JSON.stringify(turn.messages);
    },
  };
}

describe.each(["Claude", "Pi"] as const)("skills in the slash menu on %s", (agent) => {
  const cakeSkill = agent === "Pi" ? "skill:cake:prototype-ui" : "cake:prototype-ui";

  it.each(["Project Chat", "Project Session"] as const)(
    "lists them in a %s before and after the first message, and runs the chosen one",
    async (place) => {
      const { cake, user, field, offers, given } = await startWithSkill(agent);
      if (place === "Project Chat") {
        await openProjectChat(cake);
        await screen.findByRole("combobox", { name: "Message Project Chat" });
      } else await newSession(cake);
      await offers("skill:trip-notes", cakeSkill);

      await user.type(field(), "/trip{Enter}");
      expect(field()).toHaveProperty("value", "/skill:trip-notes ");
      await user.type(field(), "Lisbon{Enter}");
      expect(await given()).toContain(body);
      if (place === "Project Chat") {
        await user.click(await screen.findByRole("button", { name: /active/i }));
        const active = await screen.findByRole("list", { name: "Active skills and instructions" });
        within(active).getByText("trip-notes");
        await user.keyboard("{Escape}");
      }
      await offers("skill:trip-notes", cakeSkill);

      if (place === "Project Session") return;
      await cake.restart();
      await openProjectChat(cake);
      await screen.findByRole("combobox", { name: "Message Project Chat" });
      await offers("skill:trip-notes", cakeSkill);
    },
    60_000,
  );
});
