import { Schema } from "effect";
import { compactDiscoveryGuidance } from "../../contracts/agent/discovery-result-text";
import { AgentListInput } from "../../contracts/agent/agent-list-data";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import {
  AgentProjectAddInput,
  AgentProjectInfoInput,
  AgentProjectRemoveInput,
  AgentProjectRenameInput,
  type CakeChatProjectControl,
} from "../../contracts/projects/agent-projects";
import {
  ProjectSettingsGetInput,
  ProjectSettingsUpdateInput,
  projectBrowserGuidance,
  projectMergeQueueGuidance,
  projectIconPathGuidance,
} from "../../contracts/projects/project-settings-schema";

const projectSettingsScope =
  "Global Cake Chat can target any registered Project. A Project Chat can target only its own registered Project; other paths are rejected.";

const projectResult =
  "The registered Project: exact path (use it verbatim as workspacePath or projectPath), display name, canonical projectChatId, addedAt and lastOpenedAt.";

/** Cake Chat's Project registry: the registration, rename, removal and Project settings the sidebar offers.
 * Project Chats receive the settings operations restricted to their own Project. */
export function createCakeChatProjectOperations(
  control: CakeChatProjectControl,
): CakeOperationDefinition[] {
  return [
    {
      command: "projects.list",
      topic: "projects",
      summary: "List projects and Project Chat addresses",
      guidance: [
        'Filter names/paths with query; use projects.info for timestamps. Send directly with sessions.send { sessionId: projectChatId, text, delivery: "fyi" } for context only (no wake or action request; read only on the next human message), or use delivery: "prompt" to ask or assign now. No filesystem lookup or hashing is needed.',
        compactDiscoveryGuidance,
      ],
      inputSchema: AgentListInput,
      examples: [{}],
      result:
        "Compact path/name/projectChatId rows, total and next=N when another page exists. projectChatId is canonical and available before the chat is opened.",
      execute: (input, context) =>
        control.list(Schema.decodeUnknownSync(AgentListInput)(input), context.signal),
    },
    {
      command: "projects.info",
      topic: "projects",
      summary: "Inspect registered project",
      inputSchema: AgentProjectInfoInput,
      examples: [{ input: { path: "/Users/me/src/project" } }],
      result: projectResult,
      execute: (input, context) =>
        control.info(Schema.decodeUnknownSync(AgentProjectInfoInput)(input), context.signal),
    },
    {
      command: "projects.add",
      topic: "projects",
      summary: "Register existing directory",
      guidance: [
        "The directory must already exist. Getting the checkout there (clone, worktree, zone tree) is operational work: delegate it to an allowMutations worker first, then register the path it reports.",
        "Pass an absolute path; the name defaults to the directory's base name. Adding a path that is already registered returns that Project unchanged with alreadyRegistered: true; use projects.rename to change its name.",
        "The Project appears in the sidebar and app.state immediately. Use the returned path verbatim with sessions.create or subagents.start.",
      ],
      inputSchema: AgentProjectAddInput,
      examples: [
        { input: { path: "/Users/me/world/trees/agents" } },
        {
          input: { path: "/Users/me/src/website", name: "Website" },
          description: "Register with a custom display name.",
        },
      ],
      result: `${projectResult} alreadyRegistered reports whether it was registered before this call.`,
      limitations: [
        "Cake-managed worktrees cannot be registered; register their Project root instead.",
        "Cake keeps at most 200 registered Projects.",
      ],
      async execute(input, context) {
        context.signal.throwIfAborted();
        return control.add(
          await Schema.decodeUnknownPromise(AgentProjectAddInput)(input),
          context.signal,
        );
      },
    },
    {
      command: "projects.rename",
      topic: "projects",
      summary: "Rename project label",
      inputSchema: AgentProjectRenameInput,
      examples: [{ input: { path: "/Users/me/world/trees/agents", name: "Agents zone" } }],
      result: projectResult,
      async execute(input, context) {
        context.signal.throwIfAborted();
        return control.rename(
          await Schema.decodeUnknownPromise(AgentProjectRenameInput)(input),
          context.signal,
        );
      },
    },
    {
      command: "projects.remove",
      topic: "projects",
      summary: "Unregister project; keep files",
      guidance: [
        "Only remove a Project when the user explicitly asks. Cake stops its sessions' runtimes and terminals and forgets the Project; the directory and its Git state stay on disk.",
        "deleteSessions defaults to false, which keeps the Project's sessions on disk so re-adding the Project restores them. Set it to true only when the user explicitly asks to delete the sessions too; that is permanent.",
        "While a Project has a merge manager (mergeManagerSessionId in projects.settings.get), only the user can remove it, with Remove Project… in the sidebar. Cake refuses this command and removes nothing.",
      ],
      inputSchema: AgentProjectRemoveInput,
      examples: [
        { input: { path: "/Users/me/world/trees/agents" } },
        {
          input: { path: "/Users/me/world/trees/agents", deleteSessions: true },
          description: "Also permanently delete the Project's sessions (only on explicit request).",
        },
      ],
      result: "The removed Project path and whether its sessions were deleted.",
      async execute(input, context) {
        context.signal.throwIfAborted();
        return control.remove(
          await Schema.decodeUnknownPromise(AgentProjectRemoveInput)(input),
          context.signal,
        );
      },
    },
    {
      command: "projects.settings.get",
      topic: "projects",
      summary: "Read project settings",
      guidance: [
        "Use the exact registered path from projects.list, never a Cake-managed worktree path.",
        projectSettingsScope,
      ],
      inputSchema: ProjectSettingsGetInput,
      examples: [{ input: { projectPath: "/Users/me/src/project" } }],
      result: "The Project's path and every effective setting, defaults included.",
      async execute(input, context) {
        context.signal.throwIfAborted();
        return control.getSettings(
          await Schema.decodeUnknownPromise(ProjectSettingsGetInput)(input),
          context.signal,
        );
      },
    },
    {
      command: "projects.settings.update",
      topic: "projects",
      summary: "Patch requested project settings",
      guidance: [
        "Call projects.settings.get first. Only the fields in changes are written; unspecified settings stay unchanged. Read back with projects.settings.get before claiming success.",
        "worktreeCreateCommand checks out {branchName}; setup commands run afterward. Empty create/remove uses git worktree. Timeout 0 waits indefinitely. worktreeLanding: merge or pull-request.",
        "customInstructions is for coding sessions; projectChatInstructions for permanent Project Chat. Never move or swap text without authorization. Use settings.project-chat.get/update for expectedInstructions checks.",
        projectIconPathGuidance,
        projectBrowserGuidance,
        projectMergeQueueGuidance,
        projectSettingsScope,
      ],
      inputSchema: ProjectSettingsUpdateInput,
      examples: [
        {
          input: {
            projectPath: "/Users/me/src/project",
            changes: { worktreeLanding: "pull-request", worktreeCommandTimeoutSeconds: 600 },
          },
        },
      ],
      result: "The Project's path and every committed setting.",
      limitations: ["Unknown setting names are rejected; nothing is written."],
      async execute(input, context) {
        context.signal.throwIfAborted();
        return control.updateSettings(
          await Schema.decodeUnknownPromise(ProjectSettingsUpdateInput)(input),
          context.signal,
        );
      },
    },
  ];
}
