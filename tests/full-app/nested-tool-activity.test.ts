import { createServer, type ServerResponse } from "node:http";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { screen, waitFor, within } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import { nestedUsage } from "../fixtures/nested-tool-activity";
import { newSession, showSessions } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

const script =
  'const results = await Promise.all([tools.fixture_child({label: "slow"}), tools.fixture_child({label: "fast"}), tools.fixture_child({label: "error"})]); return results;';

/** The service behind the extension's tool. It answers each child when the test says so. */
async function startChildService() {
  const waiting = new Map<string, ServerResponse>();
  const server = createServer((request, response) => waiting.set(request.url!.slice(1), response));
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No child service address");
  return {
    waiting,
    url: `http://127.0.0.1:${address.port}`,
    answer: (child: string, status: number, output: string) =>
      waiting.get(child)!.writeHead(status).end(output),
  };
}

it("shows the parallel calls of a script while they run and after reopening the session", async () => {
  const service = await startChildService();
  const cake = await startCake({
    files: async ({ piAgent }) => {
      await writeFile(
        join(piAgent, "settings.json"),
        JSON.stringify({ defaultTools: ["+codemode"] }),
      );
      await mkdir(join(piAgent, "extensions"));
      await writeFile(
        join(piAgent, "extensions", "fixture.ts"),
        `import { Type } from "typebox";
export default (pi) => pi.registerTool({
  name: "fixture_child", label: "Fixture child", description: "Controlled child",
  parameters: Type.Object({ label: Type.String() }),
  async execute(_id, args, signal, onUpdate) {
    onUpdate?.({ content: [{ type: "text", text: args.label + " partial output" }], details: {} });
    const response = await fetch(${JSON.stringify(service.url)} + "/" + args.label, { signal });
    const output = await response.text();
    if (!response.ok) throw new Error(output);
    return { content: [{ type: "text", text: output }], details: {}, usage: ${JSON.stringify(nestedUsage)} };
  },
});`,
      );
    },
  });
  const { user } = cake;
  const composer = await newSession(cake);
  await user.type(composer, "Run parallel script children");
  await user.click(screen.getByRole("button", { name: "Send" }));
  (await cake.model.nextTurn()).call("codemode", { code: script }).end();
  await waitFor(() => expect(service.waiting.size).toBe(3));

  const log = () => document.querySelector<HTMLDetailsElement>('[data-slot="activity-group"]')!;
  const parent = () => log().querySelector<HTMLElement>('[data-slot="tool"]')!;
  const parentTrigger = () => within(parent()).getByRole("button", { name: /^codemode/ });
  const isOpen = (trigger: HTMLElement) => trigger.getAttribute("aria-expanded") === "true";
  const nested = () =>
    within(within(parent()).getByRole("region", { name: "Nested tool activity" }));
  const children = () =>
    nested()
      .getAllByRole("button", { name: /fixture_child/ })
      .map((trigger) => ({ trigger, tool: trigger.closest<HTMLElement>('[data-slot="tool"]')! }));

  await waitFor(() => expect(log()).not.toBeNull());
  await user.click(log().querySelector("summary")!);
  await waitFor(() => expect(isOpen(parentTrigger())).toBe(false));
  parentTrigger().focus();
  await user.keyboard("{Enter}");
  expect(isOpen(parentTrigger())).toBe(true);
  await within(parent()).findByText("Script");
  await waitFor(() => expect(parent().textContent).toContain(script));
  await waitFor(() => expect(children()).toHaveLength(3));
  const fast = children()[1]!;
  await user.click(fast.trigger);
  expect(isOpen(fast.trigger)).toBe(true);
  await waitFor(() => expect(fast.tool.textContent).toContain('"label": "fast"'));
  await waitFor(() => expect(fast.tool.textContent).toContain("fast partial output"));

  service.answer("fast", 200, "fast returned output");
  await waitFor(() => expect(fast.tool.textContent).toContain("fast returned output"));
  expect(isOpen(parentTrigger())).toBe(true);
  service.answer("error", 500, "Fixture child failed");
  const last = await cake.model.nextTurn();
  last.say("Nested script finished").end();
  await screen.findByText("Nested script finished");
  await waitFor(() =>
    expect(document.querySelector('[aria-description*="15 billed tokens"]')).not.toBeNull(),
  );
  await waitFor(() => expect(parent().textContent).toContain("Script failed"));
  expect(children()).toHaveLength(3);

  // The keyboard opens and closes the script. The calls inside stay as they were.
  parentTrigger().focus();
  await user.keyboard(" ");
  expect(isOpen(parentTrigger())).toBe(false);
  expect(within(parent()).queryByRole("region", { name: "Nested tool activity" })).toBeNull();
  expect(document.activeElement).toBe(parentTrigger());
  await user.keyboard("{Enter}");
  const openChildren = () => children().map(({ trigger }) => isOpen(trigger));
  expect(openChildren()).toEqual([false, true, false]);
  // Ctrl+O goes from collapsed to expanded to fully expanded, which opens the calls as well.
  await user.keyboard("{Control>}o{/Control}");
  await user.keyboard("{Control>}o{/Control}");
  await waitFor(() => expect(openChildren()).toEqual([true, true, true]));

  // Reopened, the session shows what was called and how it ended. Outputs are not saved.
  const row = (sessions: Awaited<ReturnType<typeof showSessions>>) =>
    sessions.getByRole("button", { name: /^Run parallel script children/ });
  const sessionId = row(await showSessions(cake))
    .closest("[data-session-id]")!
    .getAttribute("data-session-id")!;
  await newSession(cake);
  await waitFor(() => expect(log()).toBeNull());
  await user.click(row(await showSessions(cake)));
  await waitFor(() => expect(log()).not.toBeNull());
  if (!log().open) await user.click(log().querySelector("summary")!);
  await waitFor(() =>
    expect(document.querySelector('[aria-description*="15 billed tokens"]')).not.toBeNull(),
  );
  if (!isOpen(parentTrigger())) await user.click(parentTrigger());
  await waitFor(() => expect(parent().textContent).toContain(script));
  for (const index of [0, 1, 2]) {
    const child = () => children()[index]!;
    if (!isOpen(child().trigger)) await user.click(child().trigger);
    // The window can show its copy of the live run until the saved one arrives.
    await waitFor(() =>
      expect(child().tool.textContent).toContain("Output unavailable in saved history"),
    );
    expect(isOpen(child().trigger)).toBe(true);
  }
  expect(children()[2]!.tool.textContent).toContain("Recorded error summary");
  expect(children()[2]!.tool.textContent).toContain("Fixture child failed");

  const transcripts = (await readdir(cake.folders.home, { recursive: true })).filter(
    (path) => path.endsWith(".jsonl") && path.includes(sessionId),
  );
  expect(transcripts).toHaveLength(1);
  const entries = (await readFile(join(cake.folders.home, transcripts[0]!), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const result = entries.find(({ message }) => message?.role === "toolResult").message;
  expect(result.isError).toBe(true);
  expect(result.usage.totalTokens).toBe(15);
  expect(result.nestedCalls.calls).toHaveLength(3);
  for (const call of result.nestedCalls.calls) {
    expect(call).not.toHaveProperty("output");
    expect(call).not.toHaveProperty("usage");
  }
});
