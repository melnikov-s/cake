import { Schema } from "effect";
import { BrowserFavorites, BrowserHomeAddress } from "../browser/browser-preferences";
import {
  MergeQueueSettings,
  PROJECT_ICON_FILE_MAX_BYTES,
  ProjectSettings,
} from "../application/application-data";
import { MergeQueueModelChoice } from "../model-presets/cake-model-selection";
import { ProjectChatInstructions } from "./project-chat-instructions";

const boundedProjectPath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096));

export const projectIconPathGuidance = `Set the icon with iconPath: an absolute or ~/ path to a local PNG, JPEG, GIF or WebP file of at most ${PROJECT_ICON_FILE_MAX_BYTES.toLocaleString("en-US")} bytes. Cake reads and stores the image; never send image bytes. Transparency is preserved. Results report the icon as { mimeType, sizeBytes }.`;

/** Shared by both project settings operations. */
export const projectBrowserGuidance =
  "browserDefaultUrl: this project's browser home page; empty uses settings key browser.homePage. browserFavorites: [{name,url}], this project's favorites in bar order; the list is replaced, so include the ones to keep. Favorites for all projects: settings key browser.favorites.";

/** Shared by both project settings operations. */
export const projectMergeQueueGuidance =
  'Two settings decide independently about the finished work of delegated sessions. autoMergeEnabled in the result says whether it lands by itself; only the user can switch that, with the Auto-merge switch. mergeQueueEnabled says how it lands: true through the merge queue, which needs a mergeCheckCommand; false directly, each session on its own validation claim. false keeps mergeCheckCommand. Change mergeQueueEnabled only if the user asks for it. mergeCheckCommand: one shell command that checks finished work before it merges, run in a separate checkout; exit code 0 passes. Its steps run in order, unless a line `# parallel` stands before the last ones: then each line after it starts at the same time as the others, once the steps before it passed, and all of them finish even if one fails. Write it only if those lines do not need each other\'s results. To have only failed tests run again, it notes them in the file named by CAKE_MERGE_CHECK_FAILURE and runs only those when CAKE_MERGE_CHECK_RETRY is 1. To show how far it is and a link beside the step in the merge queue, it writes JSON such as {"status": "12 of 40 pages built", "name": "Open preview", "url": "https://example.com/builds/7"} to the file named by CAKE_MERGE_CHECK_STATUS, again whenever that changes. In the merge queue, Cake checks sessions together once with it and then merges them. Empty: there is no queue. afterMergeCommand: one shell command that runs in the project folder after each merge by Cake into it, with or without a queue, for example to install changed packages. It runs in the background, one at a time, and never delays or undoes a merge. Merges during a run lead to one more run after it. It has to find out itself whether there is anything to do, and to wait for whatever must not run beside it. If it fails or takes over two hours, this project\'s Project Chat is told with its output, and it runs again only after the next merge. Automatic batches start immediately when no other session is working toward the same queue. Otherwise mergeBatchMinutes (default 15) is the maximum wait from the oldest ready session. mergeBatchTriggerSessions (default 5, 0 disables, up to 100) starts a batch early. It takes all ready work, not just that many. mergeCheckTimeoutSeconds: from 1 to 86400. mergeQueueModel: the model of the sessions that Cake starts when a check fails, as {source: default|utility}, {source: preset, presetId} or {source: model, model}; null uses settings key models.mergeQueue, which is for all projects. A change applies to the next such session. mergeBatchStart in the result: automatic, or manual if no batch starts by itself; worktrees.setMergeBatchStart changes it. Results name the project\'s mergeManagerSessionId, if any: that session decides what merges and when, instead of the timer. Only the user can set it, under Merge queue in Project settings, and while it is set only the user can change mergeCheckCommand and mergeQueueEnabled there; agents, also the merge manager, are refused.';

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
  mergeQueueEnabled: Schema.optionalKey(MergeQueueSettings.mergeQueueEnabled),
  mergeCheckCommand: Schema.optionalKey(MergeQueueSettings.mergeCheckCommand),
  afterMergeCommand: Schema.optionalKey(MergeQueueSettings.afterMergeCommand),
  mergeBatchMinutes: Schema.optionalKey(MergeQueueSettings.mergeBatchMinutes),
  mergeBatchTriggerSessions: Schema.optionalKey(MergeQueueSettings.mergeBatchTriggerSessions),
  mergeCheckTimeoutSeconds: Schema.optionalKey(MergeQueueSettings.mergeCheckTimeoutSeconds),
  /** Null returns to the setting for all projects. */
  mergeQueueModel: Schema.optionalKey(Schema.NullOr(MergeQueueModelChoice)),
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
