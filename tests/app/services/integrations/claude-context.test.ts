import { describe, expect, it } from "vitest";
import { contextOutline } from "../../../../src/services/integrations/builtin/claude/context";
import type { JsonValue } from "../../../../src/contracts/serialization/json-contract";
import type { readSent } from "../../../../src/services/integrations/builtin/claude/native";

type Sent = NonNullable<Awaited<ReturnType<typeof readSent>>>;

const cakeText = `<cake_system_prompt>\n## Cake\n\n${"Work in this project. ".repeat(60)}`;
const cake = { instructions: cakeText, current: true };

// Shapes recorded from Claude Code 2.1.358 with a local stand-in for the API.
const usage: JsonValue = {
  totalTokens: 13_000,
  categories: [
    { id: "system_prompt", name: "System prompt", tokens: 2_000, kind: "used", color: "a" },
    { id: "system_tools", name: "System tools", tokens: 7_000, kind: "used", color: "a" },
    { id: "mcp_tools", name: "MCP tools", tokens: 300, kind: "used", color: "a" },
    { id: "mcp_instructions", name: "MCP server instructions", tokens: 100, kind: "used" },
    { id: "system_tools_deferred", name: "Deferred", tokens: 4_048, kind: "deferred" },
    { id: "memory_files", name: "Memory files", tokens: 500, kind: "used", color: "a" },
    { id: "skills", name: "Skills", tokens: 2_100, kind: "used", color: "a" },
    { id: "messages", name: "Messages", tokens: 1_000, kind: "used", color: "a" },
    { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33_000, kind: "buffer" },
    { id: "free_space", name: "Free space", tokens: 354_000, kind: "free", color: "a" },
  ],
  mcpTools: [
    { name: "mcp__cake__cake", serverName: "cake", tokens: 300, isLoaded: true },
    { name: "mcp__slow__crawl", serverName: "slow", tokens: 0, isLoaded: false },
  ],
  mcpInstructions: [{ serverName: "slow", tokens: 100 }],
  memoryFiles: [{ path: "/home/CLAUDE.md", type: "User", tokens: 500 }],
  agents: [],
  skills: {
    skillFrontmatter: [
      { name: "triage", source: "built-in", tokens: 100 },
      { name: "release-notes", source: "userSettings", path: "/skills/r/SKILL.md", tokens: 2_000 },
    ],
  },
};
const systemPrompt = [
  "\nYou are an agent.",
  "__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__",
  "# Environment\n - Platform: darwin",
  cakeText,
];
const snapshot = {
  type: "prompt_snapshot",
  systemPrompt,
  tools: [
    { name: "Bash", description: "Runs a command. ".repeat(30) },
    { name: "Edit", description: "Edits a file." },
    { name: "mcp__cake__cake", description: "Cake controls." },
  ],
  cliPrefix: "You are Claude Code.",
};
const attachments = [
  { type: "environment", snapshot: { platform: "darwin" } },
  {
    type: "skill_listing",
    content: "- release-notes: Write notes.\n  From merged changes.\n- triage: Sort issues.",
    names: ["release-notes", "triage"],
  },
  {
    type: "instructions",
    files: [
      { path: "/home/CLAUDE.md", type: "User", content: "Be brief." },
      { path: "/project/AGENTS.md", type: "Project", content: "x".repeat(400) },
    ],
  },
  { type: "agent_listing_delta", addedTypes: ["Explore"], addedLines: ["- Explore: Searches."] },
  {
    type: "deferred_tools_delta",
    addedNames: ["CronCreate", "WebSearch"],
    addedLines: ["CronCreate", "WebSearch: Searches the web."],
    removedNames: [],
  },
  { type: "deferred_tools_delta", addedNames: [], addedLines: [], removedNames: ["CronCreate"] },
  { type: "mcp_instructions_delta", addedNames: ["slow"], addedBlocks: ["## slow\nWait."] },
  { type: "prompt_snapshot", systemPrompt: ["An older prompt"] },
  snapshot,
];
const messages: Sent["messages"] = [
  {
    uuid: "1",
    role: "user",
    content: [
      { type: "text", text: "<cake_context>\nA note\n</cake_context>" },
      { type: "text", text: "Fix it" },
      { type: "image", source: { type: "base64", data: "QUJD" } },
    ],
  },
  {
    uuid: "2",
    role: "assistant",
    content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: "ls" } }],
  },
  {
    uuid: "3",
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: "a.ts" }] }],
  },
];
const outline = (sent: Sent | undefined = { attachments, messages }, value: JsonValue = usage) => {
  const { sources, ...rest } = contextOutline(value, sent, cake);
  return { ...rest, sources, named: (id: string) => sources.find((source) => source.id === id) };
};
const sum = (sources: readonly { tokens?: number; loaded?: false }[]) =>
  sources.reduce((total, { tokens = 0, loaded }) => total + (loaded === false ? 0 : tokens), 0);

describe("what Claude has in its context", () => {
  it("accounts for the whole total, without free space or tools that are not loaded", () => {
    const { sources, tokens, named, notice } = outline();
    expect(tokens).toBe(13_000);
    expect(sum(sources)).toBe(13_000);
    expect(sources.map(({ title }) => title)).toEqual([
      "Cake’s instructions",
      "Claude Code’s system prompt",
      "Claude Code’s tools",
      "MCP tools",
      "MCP server instructions",
      "Instruction files",
      "Skills",
      "Messages",
      "Tools it can load",
    ]);
    expect(named("deferred-tools")).toMatchObject({ loaded: false, tokens: 4_048 });
    expect(named("deferred-tools")?.children?.map(({ title }) => title)).toEqual([
      "mcp__slow__crawl",
      "WebSearch",
    ]);
    expect(notice).not.toContain("unavailable");
  });

  it("shows Cake's instructions apart from Claude Code's, from the prompt that was sent", () => {
    const { named } = outline();
    expect(named("cake-instructions")?.text).toBe(cakeText.trim());
    const prompt = named("system-prompt");
    expect((named("cake-instructions")?.tokens ?? 0) + (prompt?.tokens ?? 0)).toBe(2_000);
    expect(prompt?.children?.map(({ title }) => title)).toEqual([
      "Environment",
      "You are Claude Code.",
      "You are an agent.",
    ]);
  });

  it("lists each tool and skill with its size and text, largest first", () => {
    const { named } = outline();
    const tools = named("tools")?.children ?? [];
    expect(tools.map(({ title }) => title)).toEqual(["Bash", "Edit"]);
    expect(sum(tools)).toBe(7_000);
    expect(tools[0]?.text).toContain("Runs a command.");
    expect(named("mcp-tools")?.children).toEqual([
      expect.objectContaining({ title: "mcp__cake__cake", tokens: 300 }),
    ]);
    expect(named("skills")?.children).toEqual([
      expect.objectContaining({
        title: "release-notes",
        tokens: 2_000,
        source: "/skills/r/SKILL.md",
        text: "- release-notes: Write notes.\n  From merged changes.",
      }),
      expect.objectContaining({ title: "triage", tokens: 100, text: "- triage: Sort issues." }),
    ]);
    expect(named("mcp-instructions")?.children?.[0]).toMatchObject({ text: "## slow\nWait." });
  });

  it("takes a file that Claude Code counted as a message out of the messages", () => {
    const { named } = outline();
    expect(named("instruction-files")).toMatchObject({
      tokens: 600,
      children: [
        { title: "/home/CLAUDE.md", tokens: 500, text: "Be brief." },
        { title: "/project/AGENTS.md", tokens: 100 },
      ],
    });
    expect(named("messages")?.tokens).toBe(900);
  });

  it("shows messages with their context, calls and results, but no image data", () => {
    const children = outline().named("messages")?.children ?? [];
    expect(children.map(({ title }) => title)).toEqual([
      "Agents it can start",
      "Names of tools it can load",
      "You",
      "Assistant",
      "Tool result",
    ]);
    expect(children[1]?.text).toBe("WebSearch: Searches the web.");
    expect(children[2]?.text).toBe("<cake_context>\nA note\n</cake_context>\n\nFix it\n\n[Image]");
    expect(children[3]?.text).toContain('"command": "ls"');
    expect(children[4]?.text).toBe("a.ts");
  });

  it.each([
    ["is missing", undefined],
    ["has no notes", { attachments: [], messages: undefined }],
    [
      "has notes in another format",
      {
        attachments: attachments.map(({ type }) => ({ type, v2: { text: "?" } })),
        messages: undefined,
      },
    ],
    ["has something else entirely", { attachments: [null, 3, "x", []], messages: undefined }],
  ])("keeps the sizes and says that text is unavailable when the record %s", (_name, sent) => {
    const { sources, tokens, notice, named } = contextOutlineWith(sent);
    expect(tokens).toBe(13_000);
    expect(sum(sources)).toBe(13_000);
    expect(notice).toContain("text of some sources is unavailable");
    expect(named("tools")).toEqual({ id: "tools", title: "Claude Code’s tools", tokens: 7_000 });
    // Cake knows its own part, and Claude Code names the skills and files with their sizes.
    expect(named("system-prompt")).toMatchObject({
      tokens: 2_000,
      children: [{ title: "Cake’s instructions", text: cakeText }],
    });
    expect(named("skills")?.children?.map(({ title }) => title)).toEqual([
      "release-notes",
      "triage",
    ]);
  });
  const contextOutlineWith = (sent: Sent | undefined) => {
    const result = contextOutline(usage, sent, cake);
    return { ...result, named: (id: string) => result.sources.find((source) => source.id === id) };
  };

  it("does not pass off changed instructions as the ones that Claude has", () => {
    const { sources } = contextOutline(usage, undefined, { ...cake, current: false });
    expect(JSON.stringify(sources)).not.toContain("Work in this project.");
  });

  it("keeps the sizes of a changed answer, and new kinds of content", () => {
    const { sources, tokens } = contextOutline(
      {
        totalTokens: 900,
        categories: [
          { id: "memory_files", name: "Memory files", tokens: 500, kind: "used" },
          { id: "holograms", name: "Holograms", tokens: 300, kind: "used" },
          { name: "Unnamed", tokens: 100, kind: "used" },
        ],
        memoryFiles: "changed",
        skills: 4,
      },
      { attachments, messages },
      cake,
    );
    expect(tokens).toBe(900);
    expect(sum(sources)).toBe(900);
    expect(sources.map(({ title }) => title)).toEqual([
      "Instruction files",
      "Holograms",
      "Unnamed",
    ]);
  });

  it("refuses an answer without sizes instead of showing an empty context", () => {
    const answers: JsonValue[] = [{}, { totalTokens: 3, categories: [] }, null];
    for (const answer of answers)
      expect(() => contextOutline(answer, undefined, cake)).toThrow(/doesn’t know/);
  });
});
