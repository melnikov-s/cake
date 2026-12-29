import { Schema } from "effect";
import { BrowserFavorites, BrowserHomeAddress } from "../browser/browser-preferences";
import {
  MergeQueueSettings,
  PROJECT_ICON_FILE_MAX_BYTES,
  ProjectSettings,
} from "../application/application-data";
import { ProjectChatInstructions } from "./project-chat-instructions";

const boundedProjectPath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096));

export const projectIconPathGuidance = `Set the icon with iconPath: an absolute or ~/ path to a local PNG, JPEG, GIF or WebP file of at most ${PROJECT_ICON_FILE_MAX_BYTES.toLocaleString("en-US")} bytes. Cake reads and stores the image; never send image bytes. Transparency is preserved. Results report the icon as { mimeType, sizeBytes }.`;

/** Shared by both project settings operations. */
export const projectBrowserGuidance =
  "browserDefaultUrl: this project's browser home page; empty uses settings key browser.homePage. browserFavorites: [{name,url}], this project's favorites in bar order; the list is replaced, so include the ones to keep. Favorites for all projects: settings key browser.favorites.";

/** Shared by both project settings operations. */
export const projectMergeQueueGuidance =
  "mergeCheckCommand: one shell command that checks finished work before it merges, run in a separate checkout; exit code 0 passes. Its steps run in order, unless a line `# parallel` stands before the last ones: then each line after it starts at the same time as the others, once the steps before it passed, and all of them finish even if one fails. Write it only if those lines do not need each other's results. To have only failed tests run again, it notes them in the file named by CAKE_MERGE_CHECK_FAILURE and runs only those when CAKE_MERGE_CHECK_RETRY is 1. With it, delegated sessions join a merge queue that Cake checks together once and then merges. Empty: each session merges on its own validation claim. mergeBatchMinutes (default 30): how long a batch collects work after the first session joined. mergeBatchTriggerSessions (default 0, off; up to 100): so many waiting sessions start a batch before that time is up. mergeBatchMinimumSessions (default 1, up to 100): a batch waits for so many, also after the time is up. Neither limits a batch, which takes everything that can start; the trigger cannot be lower than the minimum. mergeCheckTimeoutSeconds: from 1 to 86400. Results show mergeBatchStart of a project with a queue: automatic, or manual if only the user starts batches; worktrees.setMergeBatchStart changes it. Results name the project's mergeManagerSessionId, if any: that session decides what merges and when, instead of the timer. Only the user can set it, under Merge queue in Project settings, and while it is set only the user can change mergeCheckCommand there; agents, also the merge manager, are refused.";

const ProjectSettingsChanges = Schema.Struct({
  browserDefaultUrl: Schema.optionalKey(BrowserHomeAddress),
  browserFavorites: Schema.optionalKey(BrowserFavorites),
  worktreeCreateCommand: Schema.optionalKey(ProjectSettings.fields.worktreeCreateCommand),
  worktreeSetupCommands: Schema.optionalKey(ProjectSettings.fields.worktreeSetupCommands),
  worktreeSetupInstructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_384))),
  worktreeRemoveCommand: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_384))),
  worktreeCommandTimeoutSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 86_400 })),
  ),
  worktreeLanding: Schema.optionalKey(Schema.Literals(["merge", "pull-request"])),
  mergeCheckCommand: Schema.optionalKey(MergeQueueSettings.mergeCheckCommand),
  mergeBatchMinutes: Schema.optionalKey(MergeQueueSettings.mergeBatchMinutes),
  mergeBatchTriggerSessions: Schema.optionalKey(MergeQueueSettings.mergeBatchTriggerSessions),
  mergeBatchMinimumSessions: Schema.optionalKey(MergeQueueSettings.mergeBatchMinimumSessions),
  mergeCheckTimeoutSeconds: Schema.optionalKey(MergeQueueSettings.mergeCheckTimeoutSeconds),
  customInstructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_384))),
  projectChatInstructions: Schema.optionalKey(ProjectChatInstructions.fields.instructions),
  /** Absolute or ~/ path to a PNG, JPEG, GIF or WebP file; Cake reads and stores the image itself. */
  iconPath: Schema.optionalKey(boundedProjectPath),
}).check(
  Schema.makeFilter((changes) => Object.values(changes).some((value) => value !== undefined), {
    expected: "at least one project setting",
  }),
);

export const CurrentProjectSettingsGetInput = Schema.Struct({});

export const CurrentProjectSettingsUpdateInput = Schema.Struct({
  changes: ProjectSettingsChanges,
});

export const ProjectSettingsGetInput = Schema.Struct({
  projectPath: boundedProjectPath,
});
export interface ProjectSettingsGetInput extends Schema.Schema.Type<
  typeof ProjectSettingsGetInput
> {}

export const ProjectSettingsUpdateInput = Schema.Struct({
  projectPath: boundedProjectPath,
  changes: ProjectSettingsChanges,
});
export interface ProjectSettingsUpdateInput extends Schema.Schema.Type<
  typeof ProjectSettingsUpdateInput
> {}
