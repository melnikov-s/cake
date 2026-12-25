import { Option, Predicate, Schema } from "effect";
import type { JsonValue } from "../../../../contracts/serialization/json-contract";
import type {
  IntegrationContextOutline,
  IntegrationContextSource,
} from "../../../../integration-sdk";
import type { Block, NativeEntry, readSent } from "./native";

const Categories = Schema.Struct({
  totalTokens: Schema.Number,
  categories: Schema.Array(
    Schema.Struct({
      id: Schema.optional(Schema.String),
      name: Schema.String,
      tokens: Schema.Number,
      kind: Schema.String,
    }),
  ).check(Schema.isMinLength(1)),
});
const Counted = { name: Schema.String, tokens: Schema.Number };
/** Each is decoded apart: a changed format costs its details, not the whole view. */
const details = {
  systemPromptSections: Schema.Array(Schema.Struct(Counted)),
  systemTools: Schema.Array(Schema.Struct(Counted)),
  deferredBuiltinTools: Schema.Array(Schema.Struct({ ...Counted, isLoaded: Schema.Boolean })),
  mcpTools: Schema.Array(
    Schema.Struct({
      ...Counted,
      serverName: Schema.String,
      isLoaded: Schema.optional(Schema.Boolean),
    }),
  ),
  mcpInstructions: Schema.Array(
    Schema.Struct({ serverName: Schema.String, tokens: Schema.Number }),
  ),
  memoryFiles: Schema.Array(Schema.Struct({ path: Schema.String, tokens: Schema.Number })),
  agents: Schema.Array(Schema.Struct({ agentType: Schema.String, tokens: Schema.Number })),
  skills: Schema.Struct({
    skillFrontmatter: Schema.Array(
      Schema.Struct({ ...Counted, path: Schema.optional(Schema.String) }),
    ),
  }),
};

/** What Claude Code notes in its transcript about a request. The format is its own, and
 * undocumented. */
const Names = Schema.Array(Schema.String);
const Tool = Schema.Struct({ name: Schema.String });
const Attachment = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("prompt_snapshot"),
    systemPrompt: Schema.optional(Names),
    tools: Schema.optional(Schema.Array(Schema.Record(Schema.String, Schema.Json))),
    cliPrefix: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("skill_listing"),
    content: Schema.String,
    names: Names,
  }),
  Schema.Struct({
    type: Schema.Literal("instructions"),
    files: Schema.Array(Schema.Struct({ path: Schema.String, content: Schema.String })),
  }),
  Schema.Struct({
    type: Schema.Literal("agent_listing_delta"),
    addedTypes: Names,
    addedLines: Names,
    removedTypes: Schema.optional(Names),
  }),
  Schema.Struct({
    type: Schema.Literal("deferred_tools_delta"),
    addedNames: Names,
    addedLines: Names,
    removedNames: Schema.optional(Names),
  }),
  Schema.Struct({
    type: Schema.Literal("mcp_instructions_delta"),
    addedNames: Names,
    addedBlocks: Names,
    removedNames: Schema.optional(Names),
  }),
]);
const decodeAttachment = Schema.decodeUnknownOption(Attachment);

type Sent = Awaited<ReturnType<typeof readSent>>;
type Texts = Map<string, string>;

function apply(texts: Texts, names: readonly string[], lines: readonly string[], gone = names) {
  for (const name of gone) texts.delete(name);
  for (const [index, name] of names.entries()) texts.set(name, lines[index] ?? name);
}

/** One entry of the list of skills, which can run over several lines. */
function skillTexts(content: string, names: readonly string[]): Texts {
  const starts = names
    .flatMap((name) => {
      const at = `\n${content}`.search(
        new RegExp(`\\n- ${name.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?::|\\n|$)`),
      );
      return at < 0 ? [] : [{ name, at }];
    })
    .toSorted((left, right) => left.at - right.at);
  return new Map(
    starts.map(({ name, at }, index) => [
      name,
      content.slice(at, starts[index + 1]?.at ?? content.length).trim(),
    ]),
  );
}

/** The text of everything besides the messages, as Claude Code last noted it. */
function textsOf(attachments: readonly unknown[]) {
  let prompt: readonly string[] = [];
  const tools: Texts = new Map();
  const skills: Texts = new Map();
  const files: Texts = new Map();
  const agents: Texts = new Map();
  const deferred: Texts = new Map();
  const servers: Texts = new Map();
  for (const attachment of attachments) {
    const note = Option.getOrUndefined(decodeAttachment(attachment));
    switch (note?.type) {
      case "prompt_snapshot":
        if (note.systemPrompt)
          prompt = [...(note.cliPrefix ? [note.cliPrefix] : []), ...note.systemPrompt]
            .map((text) => text.trim())
            // Claude Code splits the prompt here, and sends the parts.
            .filter((text) => text && !/^__[A-Z_]+__$/.test(text));
        if (note.tools) {
          tools.clear();
          for (const tool of note.tools)
            if (Schema.is(Tool)(tool)) tools.set(tool.name, JSON.stringify(tool, null, 2));
        }
        break;
      case "skill_listing":
        for (const [name, text] of skillTexts(note.content, note.names)) skills.set(name, text);
        break;
      case "instructions":
        for (const { path, content } of note.files) files.set(path, content);
        break;
      case "agent_listing_delta":
        apply(agents, note.addedTypes, note.addedLines, note.removedTypes);
        break;
      case "deferred_tools_delta":
        apply(deferred, note.addedNames, note.addedLines, note.removedNames);
        break;
      case "mcp_instructions_delta":
        apply(servers, note.addedNames, note.addedBlocks, note.removedNames);
        break;
      default:
    }
  }
  return { prompt, tools, skills, files, agents, deferred, servers };
}

function blockText({ type, text, thinking, name, input, content }: Block): string {
  if (type === "tool_use") return `${name} ${JSON.stringify(input, null, 2)}`;
  if (type === "image") return "[Image]";
  if (text !== undefined || thinking !== undefined) return text ?? thinking ?? "";
  if (content === undefined) return type;
  return Array.isArray(content) ? content.map(resultText).join("\n\n") : resultText(content);
}
const TextBlock = Schema.Struct({ text: Schema.String });
const ImageBlock = Schema.Struct({ type: Schema.Literal("image") });
const resultText = (block: JsonValue): string =>
  Predicate.isString(block)
    ? block
    : Schema.is(TextBlock)(block)
      ? block.text
      : Schema.is(ImageBlock)(block)
        ? "[Image]"
        : JSON.stringify(block);

function messageSource({ uuid, role, content, synthetic }: NativeEntry): IntegrationContextSource {
  const blocks = Predicate.isString(content) ? [] : content;
  return {
    id: `message-${uuid}`,
    title:
      role === "compaction"
        ? "Summary of earlier messages"
        : role === "assistant"
          ? "Assistant"
          : blocks.some(({ type }) => type === "tool_result")
            ? "Tool result"
            : synthetic
              ? "Claude Code"
              : "You",
    text: Predicate.isString(content) ? content : blocks.map(blockText).join("\n\n"),
    kind: "original",
  };
}

/** About what Claude Code itself assumes for text that it does not count. */
const estimate = (text: string) => Math.ceil(text.length / 4);
const bySize = (left: { tokens?: number }, right: { tokens?: number }) =>
  (right.tokens ?? 0) - (left.tokens ?? 0);
/** Claude Code counted only the sum, so each part gets its share by length. */
function share<A extends { readonly text: string }>(tokens: number, parts: readonly A[]) {
  const length = parts.reduce((sum, { text }) => sum + text.length, 0);
  return parts.map((part) => ({
    ...part,
    tokens: length ? Math.round((tokens * part.text.length) / length) : 0,
  }));
}
const heading = (text: string) => {
  const [line = ""] = text.split("\n");
  const title = line.replace(/^#+\s*/, "");
  return title.length > 70 ? `${title.slice(0, 70).trimEnd()}…` : title;
};
const textFrom = (texts: Texts, name: string) => {
  const text = texts.get(name);
  return text === undefined ? null : { text };
};

/**
 * What Claude has in its context. Claude Code gives the sizes (`usage`, its answer to
 * `getContextUsage`), but no text. That comes from its transcript (`sent`), if Cake can read it.
 */
export function contextOutline(
  usage: JsonValue,
  sent: Sent,
  /** Cake's part of the system prompt as it is now, and whether Claude has exactly that. */
  { instructions, current }: { readonly instructions: string; readonly current: boolean },
): IntegrationContextOutline {
  const counted = Option.getOrUndefined(Schema.decodeUnknownOption(Categories)(usage));
  if (!counted) throw new Error("Claude Code’s answer has a format that Cake doesn’t know.");
  const { categories, totalTokens } = counted;
  const detail = <A>(name: string, schema: Schema.Decoder<A>, none: A): A =>
    Option.getOrElse(
      Schema.decodeUnknownOption(schema)(
        Schema.is(Schema.Record(Schema.String, Schema.Unknown))(usage) ? usage[name] : undefined,
      ),
      () => none,
    );
  const texts = textsOf(sent?.attachments ?? []);
  const used = new Map(
    categories.flatMap((row) => (row.kind === "used" ? [[row.id ?? row.name, row.tokens]] : [])),
  );
  const mcpTools = detail("mcpTools", details.mcpTools, []);
  const sources: IntegrationContextSource[] = [];

  // Claude Code takes the total from the last reply, and everything that it can't tell apart
  // from the messages counts as one. What Cake can tell apart comes out of there again.
  let rest = used.get("messages") ?? 0;
  const apart = (text: string) => {
    const tokens = Math.min(rest, estimate(text));
    rest -= tokens;
    return tokens;
  };

  const prompt = used.get("system_prompt");
  if (prompt !== undefined) {
    const start = instructions.trim().slice(0, 64);
    const parts = share(
      prompt,
      texts.prompt.map((text, index) => ({
        text,
        title: heading(text),
        id: `system-prompt-${index}`,
      })),
    );
    const cake = start ? parts.findLast(({ text }) => text.startsWith(start)) : undefined;
    if (cake) sources.push({ ...cake, id: "cake-instructions", title: "Cake’s instructions" });
    const children: IntegrationContextSource[] = parts.length
      ? parts.filter((part) => part !== cake)
      : [
          ...(current && instructions
            ? [{ id: "cake-instructions", title: "Cake’s instructions", text: instructions }]
            : []),
          ...detail("systemPromptSections", details.systemPromptSections, []).map(
            ({ name, tokens }) => ({ id: `system-prompt-${name}`, title: name, tokens }),
          ),
        ];
    sources.push({
      id: "system-prompt",
      title: cake ? "Claude Code’s system prompt" : "System prompt",
      tokens: prompt - (cake?.tokens ?? 0),
      ...(children.length ? { children: children.toSorted(bySize) } : null),
    });
  }

  const builtin = used.get("system_tools");
  if (builtin !== undefined) {
    const sizes = new Map(
      detail("systemTools", details.systemTools, []).map(({ name, tokens }) => [name, tokens]),
    );
    const own = [...texts.tools].filter(([name]) => !name.startsWith("mcp__"));
    const children: IntegrationContextSource[] = share(
      builtin,
      own.map(([name, text]) => ({ id: `tool-${name}`, title: name, text })),
    ).map((tool) => ({ ...tool, tokens: sizes.get(tool.title) ?? tool.tokens }));
    for (const [name, tokens] of sizes)
      if (!texts.tools.has(name)) children.push({ id: `tool-${name}`, title: name, tokens });
    sources.push({
      id: "tools",
      title: "Claude Code’s tools",
      tokens: builtin,
      ...(children.length ? { children: children.toSorted(bySize) } : null),
    });
  }

  const loadedTools = mcpTools
    .filter(({ isLoaded }) => isLoaded !== false)
    .map(({ name, tokens }) => ({
      id: `tool-${name}`,
      title: name,
      ...textFrom(texts.tools, name),
      tokens: tokens || (used.has("mcp_tools") ? 0 : apart(texts.tools.get(name) ?? "")),
    }));
  if (used.has("mcp_tools") || loadedTools.length)
    sources.push({
      id: "mcp-tools",
      title: "MCP tools",
      tokens: used.get("mcp_tools") ?? loadedTools.reduce((sum, { tokens }) => sum + tokens, 0),
      children: loadedTools.toSorted(bySize),
    });

  const servers = used.get("mcp_instructions");
  if (servers !== undefined)
    sources.push({
      id: "mcp-instructions",
      title: "MCP server instructions",
      tokens: servers,
      children: detail("mcpInstructions", details.mcpInstructions, [])
        .map(({ serverName, tokens }) => ({
          id: `server-${serverName}`,
          title: serverName,
          tokens,
          ...textFrom(texts.servers, serverName),
        }))
        .toSorted(bySize),
    });

  const listed = detail("memoryFiles", details.memoryFiles, []);
  const fileCount = used.get("memory_files") ?? 0;
  const unlisted = [...texts.files]
    .filter(([path]) => !listed.some((file) => file.path === path))
    .map(([path, text]) => ({ id: `file-${path}`, title: path, source: path, text }));
  const files = [
    ...listed.map(({ path, tokens }) => ({
      id: `file-${path}`,
      title: path,
      source: path,
      tokens,
      ...textFrom(texts.files, path),
    })),
    ...(fileCount && !listed.length
      ? share(fileCount, unlisted)
      : // Claude Code counts AGENTS.md as a message until it has read it in this process.
        unlisted.map((file) => ({ ...file, tokens: apart(file.text) }))),
  ];
  if (fileCount || files.length)
    sources.push({
      id: "instruction-files",
      title: "Instruction files",
      tokens:
        listed.length || !fileCount
          ? files.reduce((sum, { tokens }) => sum + tokens, 0)
          : fileCount,
      children: files.toSorted(bySize),
    });

  const skills = used.get("skills");
  if (skills !== undefined)
    sources.push({
      id: "skills",
      title: "Skills",
      tokens: skills,
      children: detail("skills", details.skills, { skillFrontmatter: [] })
        .skillFrontmatter.map(({ name, tokens, path }, index) => ({
          id: `skill-${index}-${name}`,
          title: name,
          tokens,
          ...(path ? { source: path } : null),
          ...textFrom(texts.skills, name),
        }))
        .toSorted(bySize),
    });

  const agents = used.get("custom_agents");
  if (agents !== undefined)
    sources.push({
      id: "agents",
      title: "Custom agents",
      tokens: agents,
      children: detail("agents", details.agents, [])
        .map(({ agentType, tokens }) => ({
          id: `agent-${agentType}`,
          title: agentType,
          tokens,
          ...textFrom(texts.agents, agentType),
        }))
        .toSorted(bySize),
    });

  if (used.has("messages")) {
    const list = (id: string, title: string, lines: Texts): IntegrationContextSource[] =>
      lines.size ? [{ id, title, text: [...lines.values()].join("\n") }] : [];
    const children = [
      ...list("agent-list", "Agents it can start", texts.agents),
      ...list("deferred-list", "Names of tools it can load", texts.deferred),
      ...(sent?.messages ?? []).map(messageSource),
    ];
    sources.push({
      id: "messages",
      title: "Messages",
      tokens: rest,
      ...(children.length ? { children } : null),
    });
  }

  const known = new Set([
    "system_prompt",
    "system_tools",
    "mcp_tools",
    "mcp_instructions",
    "memory_files",
    "skills",
    "custom_agents",
    "messages",
  ]);
  for (const { id, name, tokens, kind } of categories)
    if (kind === "used" && !known.has(id ?? ""))
      sources.push({ id: id ?? name, title: name, tokens });

  const incomplete =
    !sent?.messages ||
    sources.some(
      ({ text, children }) =>
        text === undefined && !children?.some((child) => child.text !== undefined),
    );
  const later = categories.filter(({ kind }) => kind === "deferred");
  if (later.length) {
    const children = [
      ...detail("deferredBuiltinTools", details.deferredBuiltinTools, []),
      ...mcpTools,
    ]
      .filter(({ isLoaded }) => isLoaded === false)
      .map(({ name, tokens }) => ({ name, ...(tokens ? { tokens } : null) }));
    const named = new Set(children.map(({ name }) => name));
    for (const name of texts.deferred.keys()) if (!named.has(name)) children.push({ name });
    sources.push({
      id: "deferred-tools",
      title: "Tools it can load",
      tokens: later.reduce((sum, { tokens }) => sum + tokens, 0),
      loaded: false,
      children: children.toSorted(bySize).map(({ name, ...size }) => ({
        id: `deferred-${name}`,
        title: name,
        loaded: false,
        ...size,
      })),
    });
  }

  return {
    sources,
    tokens: totalTokens,
    notice: `Claude Code reports these sizes. It counts some and estimates others${
      incomplete
        ? ". The text of some sources is unavailable, because Claude Code’s record of this session doesn’t have it in a format that Cake knows."
        : ", and Cake divides a sum by the length of its parts."
    }`,
  };
}
