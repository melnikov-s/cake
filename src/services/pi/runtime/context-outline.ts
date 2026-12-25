import { relative } from "node:path";
import { Option, Schema } from "effect";
import type { ContextInspectionNode } from "../../../contracts/conversations/context-inspection";
import { jsonObjectSchema } from "../../../contracts/serialization/json-contract";
import { projectRuntimeSystemPrompt } from "./system-context-projection";

/** Display literal content without interpreting prompt text as UI instructions or Markdown. */
function contextMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return JSON.stringify(content, null, 2) ?? "";
  return content
    .map((block: unknown) => {
      if (
        Schema.is(jsonObjectSchema)(block) &&
        block.type === "text" &&
        typeof block.text === "string"
      )
        return block.text;
      return JSON.stringify(block, null, 2) ?? "";
    })
    .join("\n\n");
}

export function contextMessage(id: string, role: string, content: unknown): ContextInspectionNode {
  return {
    id,
    title:
      role === "user"
        ? "You"
        : role === "assistant"
          ? "Assistant"
          : role === "toolResult"
            ? "Tool result"
            : role,
    text: contextMessageText(content),
    kind: "original",
  };
}

const NamedTool = Schema.Struct({ name: Schema.String });

/** Each tool by itself, largest first. Their guidance in the prompt stays with the group. */
function toolSource(guidance: string, tools: readonly unknown[]): ContextInspectionNode {
  const children = tools
    .map((tool, index) => ({
      id: `tool-${index}`,
      title: Option.match(Schema.decodeUnknownOption(NamedTool)(tool), {
        onNone: () => `Tool ${index + 1}`,
        onSome: ({ name }) => name,
      }),
      text: JSON.stringify(tool, null, 2),
    }))
    .toSorted((left, right) => right.text.length - left.text.length);
  return {
    id: "tools",
    title: "Tools",
    ...(guidance ? { text: guidance } : null),
    ...(children.length ? { children } : null),
  };
}

const unescapeXml = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

/** Pi lists skills in one text. Each becomes its own entry, and the rest stays with the group. */
function skillsSource(id: string, title: string, text: string): ContextInspectionNode {
  const children: (ContextInspectionNode & { readonly text: string })[] = [];
  const rest = text.replaceAll(
    /[ \t]*<skill>\s*<name>([^<]*)<\/name>[\s\S]*?<\/skill>\n?/g,
    (skill: string, name: string) => {
      const path = /<location>([^<]*)<\/location>/.exec(skill)?.[1];
      children.push({
        id: `skill-${children.length}`,
        title: unescapeXml(name),
        text: skill.trim(),
        ...(path ? { source: unescapeXml(path) } : null),
      });
      return "";
    },
  );
  if (!children.length) return { id, title, text };
  return {
    id,
    title,
    text: rest.trim(),
    children: children.toSorted((left, right) => right.text.length - left.text.length),
  };
}

/** Use the included instruction bytes, never reread a file that may have changed since assembly. */
export function contextSources(
  prompt: string,
  tools: readonly unknown[],
  cwd: string,
): ContextInspectionNode[] {
  const sources: ContextInspectionNode[] = [];
  const toolText: string[] = [];
  const instructions = /<cake-chat-instructions>\n([\s\S]*?)\n<\/cake-chat-instructions>/;
  const globalInstructions = prompt.match(instructions);
  const parts = projectRuntimeSystemPrompt(prompt.replace(instructions, ""));
  for (const part of parts) {
    if (part.title === "AGENTS.md") {
      let index = 0;
      for (const match of part.text.matchAll(
        /<project_instructions path="([^"]+)">\n([\s\S]*?)\n<\/project_instructions>/g,
      )) {
        const path = match[1]!;
        const local = relative(cwd, path);
        sources.push({
          id: `instructions-${index++}`,
          title: local.startsWith("..") ? path : local || path,
          source: path,
          text: match[2]!,
        });
      }
      if (!index) sources.push({ id: "instructions", title: "Instructions", text: part.text });
    } else if (part.title === "Tools") {
      toolText.push(part.text);
    } else if (part.title === "Skills") {
      sources.push(skillsSource(part.id, part.title, part.text));
    } else {
      sources.push({
        id: part.id,
        title: part.title === "System" ? "System prompt" : part.title,
        text: part.text,
      });
    }
  }
  if (globalInstructions?.[1]?.trim())
    sources.push({
      id: "cake-instructions",
      title: "Cake Chat instructions",
      text: globalInstructions[1],
    });
  if (tools.length || toolText.length) sources.push(toolSource(toolText.join("\n\n"), tools));
  return sources;
}
