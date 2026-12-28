/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import {
  addedFile,
  readFile,
  removedFile,
  renderWorkLog,
} from "./work-log-presentation-workflow-fixture";

function workLog(title = "Work log") {
  const summary = screen.getByText(title, { exact: true }).closest("summary");
  const group = summary?.closest("details");
  if (!summary || !group) throw new Error("Missing work log disclosure");
  return { summary, group };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Work-log presentation workflow", () => {
  it("loads the actual home from the application boundary for display-only shortening", async () => {
    const getHomeDirectory = vi.fn(async () => "/home/alex");
    const part = { ...readFile("home"), filePath: "/home/alex/notes.ts" };
    using fixture = renderWorkLog([part], { client: { application: { getHomeDirectory } } });
    await fixture.user.click(workLog().summary);
    expect(await screen.findByRole("button", { name: "read ~/notes.ts" })).toBeDefined();
    expect(getHomeDirectory).toHaveBeenCalledTimes(1);
    await fixture.user.click(screen.getByRole("button", { name: "read ~/notes.ts" }));
    expect(screen.getByText("Contents of home")).toBeDefined();
  });

  it.each([0, 5, 49, 50, 100, 999, 1000, 1200])(
    "shows recorded tool duration %sms only once it reaches a second",
    async (durationMs) => {
      using fixture = renderWorkLog([{ ...readFile("recorded"), durationMs }]);
      await fixture.user.click(workLog().summary);
      expect(screen.queryByLabelText("elapsed time")?.textContent).toBe(
        durationMs < 1000 ? undefined : "1s",
      );
    },
  );

  it.each(["widgets.present", "artifacts.preview", "artifacts.replace", "artifacts.restore"])(
    "labels %s retained pixels as initial state outside the collapsed log",
    (command) => {
      using fixture = renderWorkLog([
        {
          id: "initial-preview",
          kind: "tool",
          name: "cake",
          input: JSON.stringify({ command }),
          state: "success",
          outputContent: [{ type: "image", mimeType: "image/png", data: "AA==" }],
        },
      ]);
      expect(workLog().group.open).toBe(false);
      expect(screen.getByText("Initial state—not current interactive view")).toBeDefined();
      expect(
        screen.getByRole("img", { name: "Initial state—not current interactive view" }),
      ).toBeDefined();
      expect(fixture).toBeDefined();
    },
  );

  it("keeps generated images and the original file path available above a collapsed log", async () => {
    const path = "/home/alex/.codex/generated_images/boat.png";
    using fixture = renderWorkLog([
      {
        id: "generation",
        kind: "tool",
        name: "image_generation",
        state: "success",
        input: "sailboat",
        filePath: path,
        outputContent: [{ type: "image", mimeType: "image/png", data: "AA==" }],
      },
    ]);
    expect(workLog().group.open).toBe(false);
    expect(screen.getByText(path)).toBeDefined();
    expect(screen.getByRole("button", { name: `Copy ${path}` })).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: `View ${path} enlarged` }));
    expect(screen.getAllByRole("img", { name: path })).toHaveLength(2);
  });

  it("reveals native image results as a tool settles and keeps them visible across log disclosure and replay", async () => {
    const tool: Extract<UiPart, { kind: "tool" }> = {
      id: "generate-image",
      kind: "tool",
      name: "codemode",
      input: "image(result.output[0]);",
      state: "running",
    };
    using fixture = renderWorkLog([tool], { streaming: true });
    expect(workLog().group.open).toBe(false);
    expect(screen.queryByRole("img")).toBeNull();
    const completed: Extract<UiPart, { kind: "tool" }> = {
      ...tool,
      state: "success",
      output: "Script completed",
      outputContent: [
        { type: "text", text: "Script completed" },
        { type: "image", mimeType: "image/png", data: "AA==" },
        { type: "image", mimeType: "image/jpeg", data: "AQ==" },
      ],
    };
    fixture.publish([completed]);
    const previews = screen.getAllByRole("img");
    expect(previews.map((preview) => preview.getAttribute("src"))).toEqual([
      "data:image/png;base64,AA==",
      "data:image/jpeg;base64,AQ==",
    ]);
    for (const preview of previews) {
      expect(preview.closest("[data-part-id]")?.getAttribute("data-part-id")).toBe(tool.id);
      expect(preview.closest("[data-slot=activity-group]")).toBeNull();
    }
    const { summary, group } = workLog();
    expect(group.open).toBe(false);
    expect(screen.queryByText("Script completed")).toBeNull();
    await fixture.user.click(summary);
    await fixture.user.click(screen.getByRole("button", { name: /^codemode/ }));
    expect(await screen.findByText("Script completed")).toBeDefined();
    expect(screen.getAllByRole("img")).toHaveLength(2);
    await fixture.user.click(summary);
    expect(screen.getAllByRole("img")).toHaveLength(2);
    fixture.publish([completed]);
    expect(workLog().group.open).toBe(false);
    expect(screen.getAllByRole("img")).toHaveLength(2);
  });

  it.each([
    {
      label: "image file reads",
      tool: {
        id: "read-image",
        kind: "tool",
        name: "read",
        input: JSON.stringify({ path: "captures/screen.png" }),
        filePath: "captures/screen.png",
        state: "success",
        output: "Read image file [image/png]",
        outputContent: [
          { type: "text", text: "Read image file [image/png]" },
          { type: "image", mimeType: "image/png", data: "AA==" },
        ],
      },
      entry: /^read captures\/screen\.png/,
      alt: "screen.png",
      hiddenText: "Read image file [image/png]",
    },
    {
      label: "browser screenshots",
      tool: {
        id: "browser-screenshot",
        kind: "tool",
        name: "cake",
        command: "browser.cdp",
        input: JSON.stringify({
          command: "browser.cdp",
          input: { method: "Page.captureScreenshot" },
        }),
        state: "success",
        outputContent: [
          { type: "text", text: '{"captured":true}' },
          { type: "image", mimeType: "image/png", data: "AA==" },
        ],
      },
      entry: /^browser\.cdp/,
      alt: "Tool output image 2",
      visibleText: '{"captured":true}',
    },
  ] satisfies {
    label: string;
    tool: Extract<UiPart, { kind: "tool" }>;
    entry: RegExp;
    alt: string;
    hiddenText?: string;
    visibleText?: string;
  }[])(
    "shows $label inside the expanded tool entry instead of beneath the log",
    async ({ tool, entry, alt, hiddenText, visibleText }) => {
      using fixture = renderWorkLog([tool]);
      const { summary, group } = workLog();
      expect(group.open).toBe(false);
      expect(screen.queryByRole("img")).toBeNull();
      expect(document.querySelector("[data-slot=tool-output-image]")).toBeNull();
      await fixture.user.click(summary);
      expect(screen.queryByRole("img")).toBeNull();
      const button = screen.getByRole("button", { name: entry });
      await fixture.user.click(button);
      const image = await screen.findByRole("img", { name: alt });
      expect(image.getAttribute("src")).toBe("data:image/png;base64,AA==");
      expect(image.closest("[data-slot=tool-details]")).not.toBeNull();
      expect(image.closest("[data-slot=activity-group]")).toBe(group);
      expect(screen.getAllByRole("img")).toHaveLength(1);
      if (hiddenText) expect(screen.queryByText(hiddenText)).toBeNull();
      if (visibleText) expect(screen.getByText(visibleText)).toBeDefined();
      expect(document.querySelector("[data-slot=tool-output-image]")).toBeNull();
      await fixture.user.click(button);
      expect(screen.queryByRole("img")).toBeNull();
    },
  );

  it.each([
    ["compact", undefined],
    ["saved by an older version", 2],
  ])("shows a %s Cake result with one field per line", async (_label, indentation) => {
    const receipt = { committed: true, revision: 4 };
    using fixture = renderWorkLog([
      {
        id: "todo-update",
        kind: "tool",
        name: "cake",
        command: "todos.update",
        input: JSON.stringify({ command: "todos.update", input: {} }),
        output: JSON.stringify(receipt, null, indentation),
        state: "success",
      },
    ]);
    await fixture.user.click(workLog().summary);
    await fixture.user.click(screen.getByRole("button", { name: /^todos\.update/ }));
    const details = document.querySelector("[data-slot=tool-details]");
    // The renderer puts each line in its own element.
    expect(details?.textContent).toContain(JSON.stringify(receipt, null, 2).replaceAll("\n", ""));
  });

  it("discloses compacted history separately from current work without treating that history as running", async () => {
    const historical = { ...readFile("historical"), origin: "compacted" as const };
    using fixture = renderWorkLog([historical, readFile("current", "running")], {
      streaming: true,
    });
    const compacted = screen.getByText("Compacted work log", { exact: true }).closest("details");
    if (!compacted) throw new Error("Missing compacted work log");
    expect(compacted.open).toBe(false);
    expect(compacted.dataset.origin).toBe("compacted");
    expect(compacted.className).toContain("opacity-80");
    const compactedSummary = within(compacted).getByText("Compacted work log");
    await fixture.user.click(compactedSummary);
    const historicalTool = within(compacted).getByRole("button", { name: /^read historical/ });
    await fixture.user.click(historicalTool);
    expect(await within(compacted).findByText("Contents of historical")).toBeDefined();
    expect(workLog().group.open).toBe(false);
    fixture.publish([historical, readFile("current")]);
    expect(compacted.open).toBe(true);
    expect(historicalTool.getAttribute("aria-expanded")).toBe("true");
    expect(workLog().summary.textContent).not.toContain("read current");
  });

  it("keeps a collapsed action mounted through streamed arguments and output, then transitions to the next action", () => {
    let tool: Extract<UiPart, { kind: "tool" }> = {
      id: "stream-bash",
      kind: "tool",
      name: "bash",
      input: '{"command":"printf',
      inputStreaming: true,
      state: "running",
    };
    using fixture = renderWorkLog([tool], { streaming: true });
    const { summary, group } = workLog();
    const action = summary.querySelector("small > span");
    expect(action).not.toBeNull();
    for (const chunk of [" streaming", " command", " arguments"]) {
      tool = { ...tool, input: tool.input + chunk };
      fixture.publish([tool], true);
      expect(workLog().group).toBe(group);
      expect(group.open).toBe(false);
      expect(summary.querySelector("small > span")).toBe(action);
      expect(action?.textContent).toContain(chunk.trim());
    }
    tool = {
      ...tool,
      input: tool.input + '"}',
      inputStreaming: false,
      output: "Streaming output",
    };
    fixture.publish([tool], true);
    expect(summary.querySelector("small > span")).toBe(action);
    const title = action?.textContent;
    tool = { ...tool, output: "More output", state: "success" };
    fixture.publish([tool], true);
    expect(summary.querySelector("small > span")).toBe(action);
    expect(action?.textContent).toBe(title);

    fixture.publish([tool, readFile("next", "running")], true);
    const nextAction = summary.querySelector("small > span");
    expect(nextAction).not.toBe(action);
    expect(nextAction?.textContent).toBe("read next.ts");
    expect(nextAction?.className).toContain("motion-safe:animate-fade-in");
    fixture.publish([tool, readFile("next")]);
    expect(summary.querySelector("small > span")).toBeNull();
    expect(summary.textContent).toContain("2 tool calls");
  });

  it("keeps the last tool active between streamed parts, then settles the group even when an individual call failed", async () => {
    const tool = readFile("current");
    using fixture = renderWorkLog([tool], { streaming: true });
    const { summary, group } = workLog();
    expect(summary.textContent).toContain("1 tool callread current.ts");
    expect(summary.querySelector('span[aria-hidden="true"]')?.className).toContain("animate-pulse");
    fixture.publish(
      [
        { ...tool, state: "error", output: "Permission denied" },
        {
          id: "answer",
          kind: "text",
          role: "assistant",
          text: "Could not read it",
          status: "streaming",
        },
      ],
      true,
    );
    expect(summary.textContent).toContain("1 tool call");
    expect(summary.textContent).not.toContain("read current.ts");
    await fixture.user.click(summary);
    const failed = within(group).getByRole("button", { name: /^read current/ });
    await fixture.user.click(failed);
    expect(await within(group).findByText("Permission denied")).toBeDefined();
    fixture.publish([
      { ...tool, state: "error", output: "Permission denied" },
      {
        id: "answer",
        kind: "text",
        role: "assistant",
        text: "Could not read it",
        status: "complete",
      },
    ]);
    expect(group.open).toBe(true);
    expect(failed.getAttribute("aria-expanded")).toBe("true");
    expect(summary.querySelector('span[aria-hidden="true"]')?.className).toContain("bg-success");
  });

  it("retains the real streaming diff and expanded activity while the elapsed clock advances", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(1_000_000);
    using fixture = renderWorkLog([addedFile("running")], { streaming: true });
    await fixture.user.click(workLog().summary);
    const diff = screen.getByRole("region", { name: "File changes to src/added.ts" });
    const steps = screen.getByRole("button", { name: "1 tool call View steps" });
    await fixture.user.click(steps);
    const tool = screen.getByRole("button", { name: /^write/ });
    await fixture.user.click(tool);
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getByRole("region", { name: "File changes to src/added.ts" })).toBe(diff);
    expect(diff.textContent).toContain("one");
    expect(diff.textContent).toContain("three");
    expect(screen.getByRole("button", { name: "1 tool call in 1s Hide steps" })).toBe(steps);
    expect(tool.getAttribute("aria-expanded")).toBe("true");
  });

  it("summarizes added and removed files without counting reads or inventing elapsed history", async () => {
    using fixture = renderWorkLog([addedFile(), readFile("read-only"), removedFile()]);
    const { summary, group } = workLog();
    expect(summary.textContent).toContain("2 edits, +3 −4");
    expect(group.open).toBe(false);
    await fixture.user.click(summary);
    const added = screen.getByRole("region", { name: "File changes to src/added.ts" });
    const removed = screen.getByRole("region", { name: "File changes to src/removed.ts" });
    expect(added.textContent).toContain("one");
    expect(added.textContent).toContain("three");
    expect(removed.textContent).toContain("oldOne");
    expect(removed.textContent).toContain("oldFour");
    const steps = within(group).getByRole("button", { name: "3 tool calls View steps" });
    await fixture.user.click(steps);
    expect(within(group).getByRole("button", { name: /^read/ })).toBeDefined();
    expect(within(group).queryByLabelText("elapsed time")).toBeNull();
  });

  it("counts live elapsed time across successive tools and freezes both group and item durations on completion", async () => {
    // Keep UI scheduling real; only the presentation clock is controlled.
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(1_000_000);
    using fixture = renderWorkLog([addedFile("running")], { streaming: true });
    const { summary, group } = workLog();
    await fixture.user.click(summary);
    expect(within(group).getByRole("button", { name: "1 tool call View steps" })).toBeDefined();
    act(() => vi.advanceTimersByTime(1_000));
    expect(
      within(group).getByRole("button", { name: "1 tool call in 1s View steps" }),
    ).toBeDefined();

    fixture.publish([addedFile(), removedFile("running")], true);
    act(() => vi.advanceTimersByTime(1_500));
    const steps = within(group).getByRole("button", {
      name: "2 tool calls in 2s View steps",
    });
    await fixture.user.click(steps);
    expect(
      within(group)
        .getAllByLabelText("elapsed time")
        .map((chip) => chip.textContent),
    ).toEqual(["1s", "1s"]);

    fixture.publish([addedFile(), removedFile()]);
    expect(group.open).toBe(true);
    act(() => vi.advanceTimersByTime(5_000));
    expect(
      within(group).getByRole("button", { name: "2 tool calls in 2s Hide steps" }),
    ).toBeDefined();
    expect(
      within(group)
        .getAllByLabelText("elapsed time")
        .map((chip) => chip.textContent),
    ).toEqual(["1s", "1s"]);
  });

  it("reconciles live starts, pending siblings and recorded result durations through reload", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(1_000_000);
    const running = { ...readFile("tool-first", "running"), startedAt: 999_000 };
    const pending = { ...readFile("tool-second", "running"), startedAt: null };
    const result = (durationMs: number) => {
      const message = {
        role: "toolResult" as const,
        toolCallId: "first",
        toolName: "read",
        content: [{ type: "text" as const, text: "Done" }],
        isError: false,
        timestamp: 1_040_000,
        durationMs,
      };
      return projectSessionEntries([
        {
          type: "message",
          id: "result",
          parentId: null,
          timestamp: new Date(message.timestamp).toISOString(),
          message,
        },
      ]);
    };
    {
      using fixture = renderWorkLog([readFile("tool-first", "running")], { streaming: true });
      await fixture.user.click(workLog().summary);
      act(() => vi.advanceTimersByTime(100));
      fixture.publish([running, pending], true);
      act(() => vi.advanceTimersByTime(2_000));
      expect(screen.getAllByLabelText("elapsed time").map((chip) => chip.textContent)).toEqual([
        "3s",
      ]);
      fixture.publish([{ ...running, state: "interrupted" }, pending], true);
      act(() => vi.advanceTimersByTime(100));
      fixture.publish([running, pending], true);
      act(() => vi.advanceTimersByTime(1_000));
      expect(screen.getByLabelText("elapsed time").textContent).toBe("4s");
      fixture.publish(result(32_021));
      expect(screen.getByLabelText("elapsed time").textContent).toBe("32s");
      // Timing can arrive without a state change, and must replace a local estimate.
      fixture.publish(result(38_224));
      expect(screen.getByLabelText("elapsed time").textContent).toBe("38s");
      act(() => vi.advanceTimersByTime(5_000));
      expect(screen.getByLabelText("elapsed time").textContent).toBe("38s");
    }
    {
      using reconnected = renderWorkLog([running, pending], { streaming: true });
      await reconnected.user.click(workLog().summary);
      expect(screen.getByLabelText("elapsed time").textContent).toBe("9s");
      act(() => vi.advanceTimersByTime(1_000));
      expect(screen.getByLabelText("elapsed time").textContent).toBe("10s");
    }
    using reloaded = renderWorkLog(result(38_224));
    await reloaded.user.click(workLog().summary);
    expect(screen.getByLabelText("elapsed time").textContent).toBe("38s");
    reloaded.publish(result(5));
    expect(screen.queryByLabelText("elapsed time")).toBeNull();
  });

  it("keeps Churning continuous through committed tools, model output and the next tool round", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(1_000_000);
    using fixture = renderWorkLog([readFile("first", "running")], { streaming: true });
    const loading = () => screen.getByRole("status", { name: "Churning in progress" });
    act(() => vi.advanceTimersByTime(1_000));
    expect(within(loading()).getByText("1s")).toBeDefined();
    fixture.publish(
      [
        readFile("first"),
        {
          id: "assistant",
          kind: "text",
          role: "assistant",
          text: "Continuing",
          status: "streaming",
        },
      ],
      true,
    );
    act(() => vi.advanceTimersByTime(1_000));
    fixture.publish([readFile("first"), readFile("second", "running")], true);
    act(() => vi.advanceTimersByTime(1_000));
    expect(within(loading()).getByText("3s")).toBeDefined();
    fixture.publish([readFile("first"), readFile("second")]);
    expect(screen.queryByRole("status", { name: "Churning in progress" })).toBeNull();
  });

  it("retains the open surviving group when a tool is removed and resets disclosure after the whole group disappears", async () => {
    using fixture = renderWorkLog([readFile("first"), readFile("second")]);
    const { summary, group } = workLog();
    await fixture.user.click(summary);
    await fixture.user.click(screen.getByRole("button", { name: /^read first/ }));
    expect(screen.getByRole("button", { name: /^read first/ }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    fixture.publish([readFile("second")]);
    expect(group.open).toBe(true);
    expect(screen.getByRole("button", { name: /^read second/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /^read first/ })).toBeNull();
    fixture.publish([]);
    fixture.publish([readFile("first")]);
    const newGroup = workLog();
    expect(newGroup.group.open).toBe(false);
    await fixture.user.click(newGroup.summary);
    expect(screen.getByRole("button", { name: /^read first/ }).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("keeps each Chat's elapsed history independent when another Chat is torn down", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(1_000_000);
    {
      using first = renderWorkLog([readFile("shared-tool", "running")], { streaming: true });
      const firstChat = within(first.container);
      await first.user.click(firstChat.getByText("Work log", { exact: true }));
      act(() => vi.advanceTimersByTime(500));
      {
        using second = renderWorkLog([readFile("shared-tool", "running")], { streaming: true });
        const secondChat = within(second.container);
        await second.user.click(secondChat.getByText("Work log", { exact: true }));
        act(() => vi.advanceTimersByTime(1_000));
        expect(firstChat.getByLabelText("elapsed time").textContent).toBe("1s");
        expect(secondChat.getByLabelText("elapsed time").textContent).toBe("1s");
      }
      act(() => vi.advanceTimersByTime(500));
      expect(firstChat.getByLabelText("elapsed time").textContent).toBe("2s");
    }
  });

  it("prunes a removed tool's elapsed history and disclosure while retaining the surviving tool", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(1_000_000);
    using fixture = renderWorkLog([readFile("first", "running"), readFile("second", "running")], {
      streaming: true,
    });
    await fixture.user.click(workLog().summary);
    await fixture.user.click(screen.getByRole("button", { name: /^read first/ }));
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getAllByLabelText("elapsed time").map((chip) => chip.textContent)).toEqual([
      "1s",
      "1s",
    ]);

    fixture.publish([readFile("second")]);
    expect(screen.queryByRole("button", { name: /^read first/ })).toBeNull();
    fixture.publish([readFile("first", "running"), readFile("second")], true);
    expect(screen.getByRole("button", { name: /^read first/ }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    // The restarted tool has no history and shows no time until it reaches a second.
    expect(screen.getAllByLabelText("elapsed time").map((chip) => chip.textContent)).toEqual([
      "1s",
    ]);
  });

  it("keeps elapsed history while assistant tokens stream and freezes it when authority completes the tool", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(1_000_000);
    using fixture = renderWorkLog([readFile("first", "running")], { streaming: true });
    await fixture.user.click(workLog().summary);
    act(() => vi.advanceTimersByTime(500));
    for (const text of ["Inspecting", "Inspecting the results"]) {
      fixture.publish(
        [
          readFile("first", "running"),
          { id: "assistant", kind: "text", role: "assistant", text, status: "streaming" },
        ],
        true,
      );
      act(() => vi.advanceTimersByTime(500));
    }
    expect(screen.getByLabelText("elapsed time").textContent).toBe("1s");
    expect(screen.getByText("Inspecting the results")).toBeDefined();
    fixture.publish([readFile("first")]);
    act(() => vi.advanceTimersByTime(2_000));
    expect(screen.getByLabelText("elapsed time").textContent).toBe("1s");
  });

  it("preserves the user's open group as live reasoning is replaced by its settled transcript identity", async () => {
    using fixture = renderWorkLog(
      [{ id: "live-reasoning", kind: "reasoning", text: "Inspecting", status: "streaming" }],
      { streaming: true },
    );
    await fixture.user.click(workLog("Reasoning").summary);
    expect(screen.getByRole("button", { name: "Thinking…" })).toBeDefined();
    fixture.publish([
      {
        id: "entry-assistant-reasoning-0",
        kind: "reasoning",
        text: "Inspected",
        status: "complete",
      },
    ]);
    expect(screen.getByRole("button", { name: "Reasoning" }).closest("details")?.open).toBe(true);
    const reasoning = screen.getByRole("button", { name: "Reasoning" });
    await fixture.user.click(reasoning);
    expect(await screen.findByText("Inspected")).toBeDefined();
  });

  const reasoning = (text: string, status: "streaming" | "complete" = "complete"): UiPart => ({
    id: "reasoning",
    kind: "reasoning",
    text,
    status,
  });
  const summaryText = (group: Element) => {
    const summary = group.querySelector("summary")!.cloneNode(true) as Element;
    // What a screen reader gets: the outgoing title is decoration.
    for (const hidden of summary.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
    return summary.textContent;
  };
  const outgoingTitle = (group: Element) =>
    group.querySelector('summary span[aria-hidden="true"]:not(:empty)')?.textContent;

  it("titles a log by its reasoning until it holds something else, then counts both", () => {
    using reasoningOnly = renderWorkLog([reasoning("Inspecting")]);
    expect(summaryText(workLog("Reasoning").group)).toBe("Reasoning");
    reasoningOnly[Symbol.dispose]();
    for (const [parts, text] of [
      [[reasoning("Inspecting"), readFile("a")], "Work logReasoning, 1 tool call"],
      [[reasoning("Inspecting"), addedFile(), removedFile()], "Work logReasoning, 2 edits, +3 −4"],
      [[reasoning(""), readFile("a")], "Work log1 tool call"],
      [[readFile("a"), readFile("b")], "Work log2 tool calls"],
    ] as const) {
      using fixture = renderWorkLog([...parts]);
      expect(summaryText(workLog().group)).toBe(text);
      expect(outgoingTitle(fixture.container)).toBeUndefined();
    }
  });

  it("turns the title of a live log on screen into the next one and keeps the log open", async () => {
    using fixture = renderWorkLog([reasoning("", "streaming")], { streaming: true });
    fixture.publish([reasoning("Inspecting", "streaming")], true);
    const { summary, group } = workLog("Reasoning");
    expect(summaryText(group)).toBe("ReasoningThinking…");
    expect(outgoingTitle(group)).toBe("Thinking…");
    fireEvent.animationEnd(within(summary).getByText("Reasoning"));
    expect(outgoingTitle(group)).toBeUndefined();

    await fixture.user.click(summary);
    fixture.publish([reasoning("Inspecting"), readFile("a", "running")], true);
    expect(workLog().group).toBe(group);
    expect(group.open).toBe(true);
    expect(summaryText(group)).toBe("Work logReasoning, 1 tool call");
    expect(outgoingTitle(group)).toBe("Reasoning");
    // The transition outlives later updates of the same log.
    fixture.publish([reasoning("Inspecting"), readFile("a"), readFile("b", "running")], true);
    expect(outgoingTitle(group)).toBe("Reasoning");
    fireEvent.animationEnd(within(summary).getByText("Work log"));
    expect(outgoingTitle(group)).toBeUndefined();
  });

  it("shows the final title at once when the row takes another log or the chat is not live", () => {
    using fixture = renderWorkLog([reasoning("Inspecting")], { streaming: true });
    fixture.publish([readFile("older"), { ...reasoning("Inspecting"), id: "newer" }], true);
    expect(outgoingTitle(workLog().group)).toBeUndefined();
    fixture.publish([reasoning("Inspecting")]);
    fixture.publish([reasoning("Inspecting"), readFile("a")]);
    expect(outgoingTitle(workLog().group)).toBeUndefined();
  });
});
