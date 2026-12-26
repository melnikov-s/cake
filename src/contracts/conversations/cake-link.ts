import { Schema } from "effect";
import { ArtifactStableRef } from "../artifacts/artifact-lineage";
import { parseCanvasLink, type CanvasTarget } from "../project-canvas/canvas-link";
import { parseSubagentLink, type SubagentReference } from "../subagents/subagent-reference";
import { parseSessionLink } from "./message-reference";

export type CakeLink =
  | ({ readonly type: "session" } & NonNullable<ReturnType<typeof parseSessionLink>>)
  | ({ readonly type: "subagent" } & SubagentReference)
  | ({ readonly type: "canvas" } & CanvasTarget)
  | { readonly type: "artifact"; readonly reference: string }
  | { readonly type: "todo"; readonly todoId: string };

/** What agents are told. Keep it in step with `parseCakeLink`. */
export const cakeLinkForms =
  "cake://session/<id>, cake://todo/<id>, cake://artifact/<id>, cake://subagent/<parent-session-id>/<handle-id>, cake://canvas/<project-chat-id>/<card-id>. Sessions and subagents also take ?message=<entry-id>, sessions ?attachment=<id>, artifacts and canvas cards @r<revision>";

export const todoLink = (todoId: string) => `cake://todo/${todoId}`;

const isTodoId = Schema.is(Schema.String.check(Schema.isUUID(4)));
function parseTodoLink(href: string) {
  const todoId = /^cake:\/\/todo\/([a-f0-9-]{36})$/i.exec(href)?.[1]?.toLowerCase();
  return todoId && isTodoId(todoId) ? { todoId } : undefined;
}

function parseArtifactLink(href: string) {
  try {
    const url = new URL(href);
    if (url.protocol !== "cake:" || url.hostname !== "artifact") return undefined;
    const reference = `cake://artifact/${decodeURIComponent(url.pathname.slice(1))}`;
    return Schema.is(ArtifactStableRef)(reference) ? { reference } : undefined;
  } catch {
    return undefined;
  }
}

export const isCakeHref = (href: string) => /^cake:/i.test(href);

/** Every kind of `cake://` link that opens something. Anything else is not a destination. */
export function parseCakeLink(href: string): CakeLink | undefined {
  const session = parseSessionLink(href);
  if (session) return { type: "session", ...session };
  const todo = parseTodoLink(href);
  if (todo) return { type: "todo", ...todo };
  const artifact = parseArtifactLink(href);
  if (artifact) return { type: "artifact", ...artifact };
  const subagent = parseSubagentLink(href);
  if (subagent) return { type: "subagent", ...subagent };
  const canvas = parseCanvasLink(href);
  if (canvas) return { type: "canvas", ...canvas };
  return undefined;
}

const code = /(```|~~~)[\s\S]*?(?:\1|$)|(`+)[^`][\s\S]*?\2/g;
const cakeDestination = /(?:\]\(\s*<?|<)(cake:[^\s)>]*)/gi;

/** The Cake links in a reply that open nothing. Quoted code is not a link. */
export function brokenCakeLinks(markdown: string): readonly string[] {
  const targets = [...markdown.replace(code, "").matchAll(cakeDestination)].map(
    (match) => match[1]!,
  );
  return [...new Set(targets)].filter((target) => !parseCakeLink(target));
}

/** Tells the agent what the user saw, so that a wrong link does not go unnoticed. */
export const brokenCakeLinksNote = (links: readonly string[]) =>
  `<cake-links>Your earlier reply had Cake links that open nothing: ${links
    .slice(0, 10)
    .map((link) => JSON.stringify(link.slice(0, 200)))
    .join(
      ", ",
    )}. The user saw only their labels. Links that open: ${cakeLinkForms}. Give the correct link if the user still needs it.</cake-links>`;
