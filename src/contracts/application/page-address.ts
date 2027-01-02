import { Option, Schema } from "effect";
import { CAKE_CHAT_SESSION_ID, isProjectChatSessionId } from "../cake-chats/cake-chat-identity";
import { SettingsPageId } from "./settings-navigation";
import type { WorkspaceNavigatorMode } from "./workspace-navigator-mode";

/** What the browser app shows, as far as its address says. IDs only: never a title, path or text. */
export type Place =
  | {
      readonly page: "conversation";
      readonly sessionId: string;
      /** Side chats opened from it, each from the one before. */
      readonly sideChats?: readonly string[];
      readonly subagent?: string;
      readonly todo?: string;
      /** The Workspace panel, where it covers the conversation. */
      readonly panel?: WorkspaceNavigatorMode;
      /** What is open in the panel's Automations. */
      readonly automation?: string;
    }
  | { readonly page: "automation-run"; readonly sessionId: string }
  /** A link to the Automations tab. Once it is there, the address names the chat it is beside. */
  | { readonly page: "automations"; readonly automationId?: string }
  /** The form for a new automation, or for a saved one. */
  | { readonly page: "automation-form"; readonly automationId?: string }
  | { readonly page: "settings"; readonly section: SettingsPageId }
  | { readonly page: "usage" }
  | { readonly page: "artifacts" }
  | { readonly page: "start" };

export type ConversationPlace = Extract<Place, { page: "conversation" }>;

export const GLOBAL_CHAT_PLACE: ConversationPlace = {
  page: "conversation",
  sessionId: CAKE_CHAT_SESSION_ID,
};

const MAX_ADDRESS = 1024;
const MAX_SIDE_CHATS = 8;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Also IDs that an integration made. They cannot name a path or carry a query. */
const id = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const projectChatPrefix = "project-chat:";
const panels = {
  "to-dos": "todos",
  automations: "automations",
  sessions: "sessions",
  "my-sessions": "my-sessions",
} as const;
const panelName = (mode: WorkspaceNavigatorMode) => (mode === "todos" ? "to-dos" : mode);
const isPanel = (value: string): value is keyof typeof panels => Object.hasOwn(panels, value);

const isPermanent = (sessionId: string) =>
  sessionId === CAKE_CHAT_SESSION_ID || isProjectChatSessionId(sessionId);
/** A permanent chat's side chats repeat its ID in theirs. The address says it once. */
const sideChatPrefix = (owner: string) => (isPermanent(owner) ? `${owner}:side-chat:` : "");

/**
 * Reads an address of this app: a path and query, nothing else. It is untrusted input, so anything
 * unexpected makes it no address at all.
 */
export function parsePageAddress(address: string): Place | undefined {
  if (address.length > MAX_ADDRESS || !/^\/(?!\/)[\w/:?&=-]*$/.test(address)) return undefined;
  const [path = "", query, ...extra] = address.split("?");
  if (extra.length) return undefined;
  const [, page, ...rest] = path.split("/");
  if (page === "cake-chat") return conversation(CAKE_CHAT_SESSION_ID, rest, query);
  const [first, ...more] = rest;
  if (page === "project-chat") {
    const sessionId = `${projectChatPrefix}${first}`;
    return isProjectChatSessionId(sessionId) ? conversation(sessionId, more, query) : undefined;
  }
  if (page === "session")
    return first && id.test(first) && first !== CAKE_CHAT_SESSION_ID
      ? conversation(first, more, query)
      : undefined;
  if (page === "automations" && query === undefined) return automations(rest);
  if (query !== undefined || more.length) return undefined;
  if (page === "automation-run")
    return first && id.test(first) ? { page: "automation-run", sessionId: first } : undefined;
  if (page === "settings") {
    const section = Schema.decodeUnknownOption(SettingsPageId)(first);
    return Option.isSome(section) ? { page: "settings", section: section.value } : undefined;
  }
  if (first !== undefined) return undefined;
  if (page === "usage" || page === "artifacts" || page === "start") return { page };
  return undefined;
}

function automations([name, action, ...more]: readonly string[]): Place | undefined {
  if (more.length) return undefined;
  if (name === undefined) return { page: "automations" };
  if (name === "new" && action === undefined) return { page: "automation-form" };
  if (!uuid.test(name)) return undefined;
  if (action === undefined) return { page: "automations", automationId: name };
  return action === "edit" ? { page: "automation-form", automationId: name } : undefined;
}

function conversation(
  sessionId: string,
  segments: readonly string[],
  query: string | undefined,
): ConversationPlace | undefined {
  const sideChats: string[] = [];
  let subagent: string | undefined;
  if (segments.length % 2) return undefined;
  for (let index = 0; index < segments.length; index += 2) {
    const [kind, value = ""] = segments.slice(index, index + 2);
    // A subagent ends the address.
    if (subagent !== undefined || !id.test(value)) return undefined;
    if (kind === "side-chat" && sideChats.length < MAX_SIDE_CHATS)
      sideChats.push(sideChatPrefix(sessionId) + value);
    else if (kind === "subagent" && uuid.test(value)) subagent = value;
    else return undefined;
  }
  let todo: string | undefined;
  let panel: WorkspaceNavigatorMode | undefined;
  let automation: string | undefined;
  for (const pair of query === undefined ? [] : query.split("&")) {
    const [name, value = "", ...extra] = pair.split("=");
    if (extra.length) return undefined;
    if (name === "todo" && todo === undefined && uuid.test(value) && isPermanent(sessionId))
      todo = value;
    else if (name === "panel" && panel === undefined && isPanel(value)) panel = panels[value];
    else if (name === "automation" && automation === undefined && uuid.test(value))
      automation = value;
    else return undefined;
  }
  return {
    page: "conversation",
    sessionId,
    ...(sideChats.length ? { sideChats } : null),
    ...(subagent ? { subagent } : null),
    ...(todo ? { todo } : null),
    ...(panel ? { panel } : null),
    ...(automation && panel === "automations" ? { automation } : null),
  };
}

/** The address of a place. What an address cannot name is left out, up to its conversation. */
export function pageAddress(place: Place): string {
  if (place.page !== "conversation") {
    if (place.page === "settings") return `/settings/${place.section}`;
    if (place.page === "automation-run")
      return id.test(place.sessionId) ? `/automation-run/${place.sessionId}` : "/automations";
    if (place.page === "automations")
      return place.automationId ? `/automations/${place.automationId}` : "/automations";
    if (place.page === "automation-form")
      return place.automationId ? `/automations/${place.automationId}/edit` : "/automations/new";
    return `/${place.page}`;
  }
  const { sessionId, sideChats = [], subagent, todo, panel, automation } = place;
  let path: string;
  if (sessionId === CAKE_CHAT_SESSION_ID) path = "/cake-chat";
  else if (isProjectChatSessionId(sessionId))
    path = `/project-chat/${sessionId.slice(projectChatPrefix.length)}`;
  else if (id.test(sessionId)) path = `/session/${sessionId}`;
  else return "/start";
  const prefix = sideChatPrefix(sessionId);
  const names = sideChats.map((chat) => (chat.startsWith(prefix) ? chat.slice(prefix.length) : ""));
  if (names.length <= MAX_SIDE_CHATS && names.every((name) => id.test(name))) {
    for (const name of names) path += `/side-chat/${name}`;
    if (subagent && uuid.test(subagent)) path += `/subagent/${subagent}`;
  }
  const query = [
    ...(todo && uuid.test(todo) && isPermanent(sessionId) ? [`todo=${todo}`] : []),
    ...(panel ? [`panel=${panelName(panel)}`] : []),
    ...(panel === "automations" && automation && uuid.test(automation)
      ? [`automation=${automation}`]
      : []),
  ];
  return query.length ? `${path}?${query.join("&")}` : path;
}

/** The same address in its one spelling, or undefined when it is not an address of this app. */
export function canonicalPageAddress(address: string): string | undefined {
  const place = parsePageAddress(address);
  return place && pageAddress(place);
}

const signInPath = "/auth/login";
const returnParameter = "?return=";

/** The sign-in page that comes back to an address of this app. Any other address is left out. */
export function signInAddress(address: string): string {
  const page = canonicalPageAddress(address);
  return page ? `${signInPath}${returnParameter}${encodeURIComponent(page)}` : signInPath;
}

/**
 * Where a request for the sign-in page wants to come back to. A link to that page can come from
 * anywhere, so only an address of this app counts. Undefined when it is another page.
 */
export function signInReturn(url: string): string | undefined {
  if (url === signInPath) return "/";
  const start = signInPath + returnParameter;
  if (!url.startsWith(start)) return undefined;
  try {
    return canonicalPageAddress(decodeURIComponent(url.slice(start.length))) ?? "/";
  } catch {
    return "/";
  }
}
