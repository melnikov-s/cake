import { appendFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { installFakeClaude } from "../helpers/fakeClaude";
import { newSession } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

const presetId = "10000000-0000-4000-8000-0000000000c1";

it("shows what a Claude session left running, with its output, until it ends", async () => {
  let fake!: ReturnType<typeof installFakeClaude>;
  const cake = await startCake({
    files: async ({ home, state }) => {
      await mkdir(state, { recursive: true });
      await writeFile(
        join(state, "builtin-integrations.json"),
        JSON.stringify({ version: 1, enabled: ["cake.claude"] }),
      );
      fake = installFakeClaude(home);
      // Restored with the rest of the environment when the test finishes.
      Object.assign(process.env, fake.env);
    },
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
  });
  const { user } = cake;
  const send = async (text: string) => {
    const composer = screen.getByRole("combobox", { name: "Message" });
    await user.type(composer, text.replaceAll(/[{[]/g, "$&$&"));
    await user.click(screen.getByRole("button", { name: "Send" }));
  };
  const leave = (...jobs: object[]) => send(`Leave jobs ${JSON.stringify(jobs)}`);
  const suite = { id: "suite", description: "Run the full Electron suite", command: "pnpm e2e" };
  const captures = { id: "captures", description: "Capture the composer screenshots" };
  const write = async (id: string, text: string) => {
    const jobs = join(fake.config, "jobs");
    const [session = ""] = await readdir(jobs);
    await appendFile(join(jobs, session, "tasks", `${id}.output`), text);
  };

  await newSession(cake);
  await leave(suite, captures);
  const list = within(await screen.findByRole("list", { name: "Background jobs" }));
  const row = (name: string) => list.getByRole("button", { name: new RegExp(`^${name}`) });
  await waitFor(() => expect(row(captures.description).textContent).toMatch(/Running \d+ s/));
  await screen.findByRole("button", { name: "Background jobs, 2 running" });

  await write("captures", "[cake:validation] queued #7 pnpm visual:capture, position 2\n");
  await screen.findByRole("button", { name: "Background jobs, 1 running, 1 queued" });
  await waitFor(() =>
    expect(row(captures.description).textContent).toMatch(/Queued \d+ s.*Last output \d+ s ago/),
  );
  await user.click(row(suite.description));
  const output = await screen.findByRole("group", { name: `Output of ${suite.description}` });
  const printed = () => output.querySelector("pre")?.textContent;
  await within(output).findByText("No output yet");
  const command = await screen.findByRole("group", { name: `Command of ${suite.description}` });
  expect(command.querySelector("pre")?.textContent).toBe(suite.command);
  await write("suite", "[611/1184] <b>undo</b>\n");
  await waitFor(() => expect(printed()).toBe("[611/1184] <b>undo</b>"));
  await write("suite", "[612/1184] redo\n");
  await waitFor(() => expect(printed()).toBe("[611/1184] <b>undo</b>\n[612/1184] redo"));

  await leave(captures);
  await screen.findByRole("button", { name: "Background jobs, 1 queued" });
  await waitFor(() => expect(screen.queryByText(suite.description)).toBeNull());
  await leave();
  await waitFor(() => expect(screen.queryByRole("list", { name: "Background jobs" })).toBeNull());
  expect(screen.queryByRole("button", { name: /^Background jobs/ })).toBeNull();
});
