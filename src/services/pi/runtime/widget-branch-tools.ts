import { realpath, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { Skill, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Tool } from "@earendil-works/pi-ai";
import type { TSchema } from "typebox";
import { Schema } from "effect";
import { jsonValueSchema } from "../../../contracts/serialization/json-contract";
import type { WidgetCandidate } from "../../../contracts/widgets/widget-candidate";
import { readPage, widgetFileActions } from "../../widgets/widget-file-actions";
import { canonicalPathIsInsideRoot } from "./workspace-paths";

/** The parent tools a widget side chat reuses as its file tools. */
const widgetFileToolNames = ["read", "write", "edit"] as const;
const isWidgetFileTool = (name: string): name is (typeof widgetFileToolNames)[number] =>
  widgetFileToolNames.some((tool) => tool === name);

const parseInput = Schema.decodeUnknownSync(jsonValueSchema);

/**
 * A widget side chat must declare exactly the parent's tools: any declaration
 * change becomes a system update, and providers then re-read the whole inherited
 * conversation instead of reusing its prompt cache. So Cake keeps every inherited
 * declaration byte-identical and replaces only what the tools do:
 *
 * - `write`/`edit` change this operation's private widget files.
 * - `read` reads widget files or discovered skill resources.
 * - every other tool refuses.
 */
export async function createWidgetBranchTools(options: {
  cwd: string;
  declarations: ReadonlyArray<Tool>;
  candidate: WidgetCandidate;
  allowState: boolean;
  skills: ReadonlyArray<Skill>;
  onChange?(): void;
}): Promise<ToolDefinition[]> {
  const missing = widgetFileToolNames.filter(
    (name) => !options.declarations.some((tool) => tool.name === name),
  );
  if (missing.length > 0)
    throw new Error(
      `The parent conversation does not declare ${missing.join(", ")}. A widget side chat must reuse the parent's tools to keep its prompt cache, so widget generation is unavailable here.`,
    );
  const roots = await Promise.all(options.skills.map((skill) => realpath(skill.baseDir)));
  const actions = widgetFileActions({
    ...options,
    readOther: async (input, signal) => {
      const path = resolve(options.cwd, input.path);
      if (!roots.some((root) => canonicalPathIsInsideRoot(root, path)))
        throw new Error("Only widget files and discovered skill resources may be read here");
      const canonical = await realpath(path);
      // Recheck the exact path that will be opened, not just its spelling.
      if (!roots.some((root) => canonicalPathIsInsideRoot(root, canonical)))
        throw new Error("Skill resource resolves outside its directory");
      const metadata = await stat(canonical);
      if (!metadata.isFile() || metadata.size > 1_048_576)
        throw new Error("Skill resource must be a file no larger than 1 MiB");
      const text = await readFile(canonical, "utf8");
      signal?.throwIfAborted();
      return readPage(text, input);
    },
  });
  const refuse = (name: string) => async () => {
    throw new Error(
      `${name} is unavailable while building a widget. Use read, write and edit on widget/ files only.`,
    );
  };

  return options.declarations.map((declaration) => {
    const name = declaration.name;
    const tool: ToolDefinition = {
      name,
      label: name,
      description: declaration.description,
      // SAFETY: the inherited declaration is the JSON Schema Pi recorded for this tool.
      parameters: declaration.parameters as TSchema,
      executionMode: "sequential",
      execute: isWidgetFileTool(name)
        ? async (id, params, signal) => ({
            content: [{ type: "text", text: await actions[name](id, parseInput(params), signal) }],
            details: undefined,
          })
        : refuse(name),
    };
    // Declarations compare constrained sampling too, so it must match exactly.
    if (declaration.constrainedSampling !== undefined)
      tool.constrainedSampling = declaration.constrainedSampling;
    return tool;
  });
}
