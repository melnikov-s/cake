import { createHash } from "node:crypto";
import { Effect } from "effect";
import {
  CAKE_CHAT_SESSION_ID,
  PROJECT_CHAT_PREFIX,
} from "../../contracts/cake-chats/cake-chat-identity";
import { cakeChatSessionDirectory } from "../../services/cake-chats/cake-chat-directories";
import type { ChatSource } from "../../contracts/cake-chats/chat-memory";
import { CakeChatError } from "../../contracts/cake-chats/cake-chat-data";
import { ApplicationState } from "../../services/storage/ApplicationState";
import type {
  CakeChatLocation,
  CakeChatRuntimeConfiguration,
} from "../../services/cake-chats/CakeChatConfiguration";
import type { CakePaths } from "../../config/CakePaths";

export const projectChatSessionId = (projectPath: string) =>
  PROJECT_CHAT_PREFIX + createHash("sha256").update(projectPath).digest("hex");

export const projectLocation = (
  global: CakeChatLocation,
  projectPath: string,
): CakeChatLocation => ({
  workingDirectory: projectPath,
  sessionDirectory: cakeChatSessionDirectory(
    global.sessionDirectory,
    projectChatSessionId(projectPath),
  )!,
});

export const registeredProjectChat = Effect.fn("CakeChats.registeredProjectChat")(function* (
  sessionId: string,
) {
  const application = yield* ApplicationState;
  const project = application
    .snapshot()
    .projects.find((item) => projectChatSessionId(item.path) === sessionId);
  if (!project)
    return yield* new CakeChatError({
      operation: "locate",
      message: "Project Chat belongs to no registered project",
    });
  return project;
});

/** The name of a permanent chat wherever another chat or the user reads it. */
export const permanentChatTitle = Effect.fn("CakeChats.permanentChatTitle")(function* (
  sessionId: string,
) {
  if (sessionId === CAKE_CHAT_SESSION_ID) return "Cake Chat";
  return yield* registeredProjectChat(sessionId).pipe(
    Effect.map((project) => `${project.name} / Project Chat`),
    Effect.orElseSucceed(() => "Project Chat"),
  );
});

/** Resolve only registered projects. Neither renderer input nor memory chooses storage paths. */
export const resolve = Effect.fn("CakeChats.resolveLocation")(function* (
  global: CakeChatLocation,
  sessionId: string,
) {
  if (sessionId === CAKE_CHAT_SESSION_ID) return global;
  const project = yield* registeredProjectChat(sessionId);
  return projectLocation(global, project.path);
});

/** Where a permanent chat's sessions keep their files: with the chat, apart from the project's
 * own sessions. Undefined if the chat's project was removed. */
export const chatSourceLocation = Effect.fn("CakeChats.chatSourceLocation")(function* (
  global: CakeChatLocation,
  { chatId }: Pick<ChatSource, "chatId">,
) {
  return yield* resolve(global, chatId).pipe(Effect.orElseSucceed(() => undefined));
});

export interface CakeChatLocationOptions {
  readonly homeDirectory: string;
  readonly sessionDirectory: string;
}

export const make = (options: CakeChatLocationOptions): CakeChatLocation => ({
  workingDirectory: options.homeDirectory,
  sessionDirectory: options.sessionDirectory,
});

/** The process's one Cake Chat configuration. Backend services and every endpoint must share it:
 * runtimes are keyed by location, so two working directories would open the same chat twice. */
export const configuration = (options: {
  readonly homeDirectory: string;
  readonly paths: Pick<CakePaths, "cakeChat" | "piAgent">;
}): CakeChatRuntimeConfiguration => ({
  agentDirectory: options.paths.piAgent,
  location: make({
    homeDirectory: options.homeDirectory,
    sessionDirectory: options.paths.cakeChat,
  }),
});
