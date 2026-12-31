import { Rpc, RpcGroup } from "effect/rpc";
import { ProjectError } from "../../contracts/projects/project-error";
import {
  cakeRpcPayloadSchemas,
  cakeRpcSuccessSchemas,
} from "../../contracts/application/cake-rpc-contract";

const workspaceRpc = <Type extends keyof typeof cakeRpcPayloadSchemas>(
  tag: `workspaces.${Type}`,
  type: Type,
) =>
  Rpc.make(tag, {
    payload: cakeRpcPayloadSchemas[type],
    success: cakeRpcSuccessSchemas[type],
    error: ProjectError,
  });

export const WorkspaceRpc = RpcGroup.make(
  workspaceRpc("workspaces.post-process-dictation", "post-process-dictation"),
  workspaceRpc("workspaces.post-process-prompt", "post-process-prompt"),
  workspaceRpc("workspaces.set-post-process-prompts-on-send", "set-post-process-prompts-on-send"),
  workspaceRpc("workspaces.set-keep-awake-while-agents-work", "set-keep-awake-while-agents-work"),
  workspaceRpc("workspaces.set-resource-alerts", "set-resource-alerts"),
  workspaceRpc("workspaces.generate-session-title", "generate-session-title"),
  workspaceRpc("workspaces.set-utility-model", "set-utility-model"),
  workspaceRpc("workspaces.set-memory-recall-model", "set-memory-recall-model"),
  workspaceRpc("workspaces.set-merge-queue-model", "set-merge-queue-model"),
  workspaceRpc("workspaces.set-speech-end-model", "set-speech-end-model"),
  workspaceRpc("workspaces.judge-speech-end", "judge-speech-end"),
  workspaceRpc("workspaces.speech-end-status", "speech-end-status"),
  workspaceRpc(
    "workspaces.set-dictation-cleanup-minimum-characters",
    "set-dictation-cleanup-minimum-characters",
  ),
  workspaceRpc("workspaces.change-browser-preferences", "change-browser-preferences"),
  workspaceRpc("workspaces.set-left-toolbar-preferences", "set-left-toolbar-preferences"),
  workspaceRpc("workspaces.set-cake-prompts", "set-cake-prompts"),
  workspaceRpc("workspaces.set-cake-chat-preferences", "set-cake-chat-preferences"),
  workspaceRpc("workspaces.set-global-custom-instructions", "set-global-custom-instructions"),
  workspaceRpc("workspaces.set-session-instructions", "set-session-instructions"),
  workspaceRpc("workspaces.load-staged-slash-commands", "load-staged-slash-commands"),
  workspaceRpc("workspaces.generate-project-icon", "generate-project-icon"),
  workspaceRpc("workspaces.register-project", "register-project"),
  workspaceRpc("workspaces.rename-project", "rename-project"),
  workspaceRpc("workspaces.set-project-settings", "set-project-settings"),
  workspaceRpc("workspaces.remove-project", "remove-project"),
  workspaceRpc("workspaces.delete-session", "delete-session"),
  workspaceRpc("workspaces.set-session-unread", "set-session-unread"),
  workspaceRpc("workspaces.restart-pi", "restart-pi"),
  workspaceRpc("workspaces.inspect-workspace", "inspect-workspace"),
);
