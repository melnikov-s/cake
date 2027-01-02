import { BrowserFavorites, BrowserHomeAddress } from "../browser/browser-preferences";
import { Effect, Schema } from "effect";
import { ProjectTodo, ProjectTodos } from "../projects/project-todos";
import { TodoRecommendations } from "../projects/todo-recommendations";
import { WidgetAttachment } from "../widgets/widget-attachment";
import { SessionPluginControls } from "./session-plugin-controls";
import { SpeechEndModel } from "../dictation/speech-end";
import { ThinkingLevel } from "../models/catalog";
import { integrationSelectionFields, validModelIdentity } from "../models/integration-model-data";
import { SESSION_LABEL_COLORS } from "../../utils/session-label-palette";
import { CakePromptOverrides } from "./cake-prompt-data";
import { NonChatModelPreferences } from "../models/non-chat-model-data";
import { CakeModelChoice, MergeQueueModelChoice } from "../model-presets/cake-model-selection";

export { SESSION_LABEL_COLORS } from "../../utils/session-label-palette";

const boundedString = (maximum: number) => Schema.String.check(Schema.isMaxLength(maximum));
const nonEmptyBoundedString = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum));
const boundedArray = <S extends Schema.Top>(item: S, maximum: number) =>
  Schema.Array(item).check(Schema.isMaxLength(maximum));

export const TodoListLayout = Schema.Literals(["flat", "project"]);
export type TodoListLayout = typeof TodoListLayout.Type;
export const DEFAULT_TODO_LIST_LAYOUT: TodoListLayout = "flat";

export const LeftToolbarLayout = Schema.Literals(["full", "slim", "dynamic"]);
export const RecentConversationCount = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 10 }),
);
const LeftToolbarPreferences = Schema.Struct({
  autoHide: Schema.Boolean,
  layout: LeftToolbarLayout,
  previousLayout: Schema.optionalKey(LeftToolbarLayout),
  recentCount: Schema.optionalKey(RecentConversationCount),
});
export const LeftToolbarChange = Schema.Struct({
  recentCount: Schema.optionalKey(RecentConversationCount),
  autoHide: Schema.optionalKey(Schema.Boolean),
  layout: Schema.optionalKey(LeftToolbarLayout),
});

export const DEFAULT_DICTATION_CLEANUP_MINIMUM_CHARACTERS = 280;
export const DictationCleanupMinimumCharacters = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
);

export const UtilityModel = Schema.Struct({
  provider: nonEmptyBoundedString(256),
  modelId: nonEmptyBoundedString(512),
  thinkingLevel: ThinkingLevel,
});

export const CakeChatPreferences = Schema.Struct({
  /** Absent uses the 300k-token default, or less if the model window is too small for it. */
  contextLimitTokens: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 2_048, maximum: 2_000_000 })),
  ),
  /** Model for history summaries; absent means the utility model. */
  /** What Cake Chat subagents launched without a model use; absent means inherit. */
  subagentDefaultModel: Schema.optionalKey(CakeModelChoice),
  instructions: boundedString(16_384),
});
export interface CakeChatPreferences extends Schema.Schema.Type<typeof CakeChatPreferences> {}

export const ModelPreset = Schema.Struct({
  ...integrationSelectionFields,
  promptFile: Schema.optionalKey(Schema.NonEmptyString),
  id: Schema.String.check(Schema.isUUID(4)),
  name: Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(80)),
  provider: boundedString(256),
  modelId: boundedString(512),
  thinkingLevel: ThinkingLevel,
  fastMode: Schema.Boolean,
}).check(validModelIdentity);

/** Storage-only legacy records, retained unchanged for a separate persisted-data migration.
 * There is no legacy renderer, SDK or agent control surface. New widgets use artifact lineages. */
const sessionPluginFields = {
  sessionId: nonEmptyBoundedString(256),
  id: nonEmptyBoundedString(256),
  title: nonEmptyBoundedString(512),
  slot: Schema.Literal("composer.above"),
  hidden: Schema.optionalKey(Schema.Boolean),
  createdAt: nonEmptyBoundedString(64),
  updatedAt: nonEmptyBoundedString(64),
};
const SessionPlugin = Schema.Union([
  Schema.Struct({
    ...sessionPluginFields,
    source: nonEmptyBoundedString(1_048_576),
    state: Schema.Json,
    generationSessionId: Schema.optionalKey(nonEmptyBoundedString(256)),
  }),
  Schema.Struct({
    ...sessionPluginFields,
    preset: Schema.Literal("action-bar"),
    state: SessionPluginControls,
  }),
]);

const SessionPluginSharedState = Schema.Struct({
  sessionId: nonEmptyBoundedString(256),
  key: nonEmptyBoundedString(256),
  value: Schema.Json,
});

const IsoTimestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/),
);

export const PROJECT_ICON_DATA_MAX_LENGTH = 1_000_000;
/** Largest image file whose base64 encoding fits PROJECT_ICON_DATA_MAX_LENGTH. */
export const PROJECT_ICON_FILE_MAX_BYTES = (PROJECT_ICON_DATA_MAX_LENGTH / 4) * 3;

export const ProjectIcon = Schema.Struct({
  mimeType: Schema.Literals(["image/png", "image/jpeg", "image/gif", "image/webp"]),
  data: boundedString(PROJECT_ICON_DATA_MAX_LENGTH),
});

export interface ProjectIcon extends Schema.Schema.Type<typeof ProjectIcon> {}

/** With `manual`, no batch of the merge queue starts by itself. */
export const MergeBatchStart = Schema.Literals(["automatic", "manual"]);
export type MergeBatchStart = typeof MergeBatchStart.Type;

/** The merge queue's settings, also as the changes that agents may make. */
export const MergeQueueSettings = {
  /** How work lands, not whether it does. Off keeps the check command, and each session merges on
   * its own claim. */
  mergeQueueEnabled: Schema.Boolean,
  /** Checks finished work together before it merges. Without one there is no queue. */
  mergeCheckCommand: boundedString(16_384),
  /** Runs in the project's own checkout, in the background, each time Cake merged work into it. */
  afterMergeCommand: boundedString(16_384),
  /** Maximum wait from the oldest ready session while others are working. */
  mergeBatchMinutes: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_440 })),
  /** So many waiting sessions start a batch before its time is up. 0 is off. Not a maximum. */
  mergeBatchTriggerSessions: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  /** Always finite: a check that hangs would hold up every merge. */
  mergeCheckTimeoutSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })),
};

export const ProjectSettings = Schema.Struct({
  /** This project's home page. Empty or absent uses the one for all projects. Older saved values
   * were not checked, so writers validate a new one with BrowserHomeAddress. */
  browserDefaultUrl: Schema.optionalKey(boundedString(16_384)),
  browserFavorites: Schema.optionalKey(BrowserFavorites),
  /** Checks out the Cake-created `{branchName}` in a new worktree. Empty runs `git worktree add`. */
  worktreeCreateCommand: boundedString(16_384),
  worktreeSetupCommands: boundedString(65_536),
  /** Removes a checkout. Empty runs `git worktree remove`. */
  worktreeRemoveCommand: boundedString(16_384).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
  ),
  /** Per-command limit for the create, setup and remove commands; 0 waits indefinitely. */
  worktreeCommandTimeoutSeconds: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 86_400 }),
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  /** `pull-request` projects land outside Cake: Cake never merges their worktrees locally. */
  worktreeLanding: Schema.Literals(["merge", "pull-request"]).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("merge" as const)),
  ),
  mergeQueueEnabled: MergeQueueSettings.mergeQueueEnabled.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true)),
  ),
  mergeCheckCommand: MergeQueueSettings.mergeCheckCommand.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
  ),
  /** When batches start. ApplicationStorage takes it from `autoMergeEnabled` for projects saved
   * before it had a value of its own. */
  mergeBatchStart: MergeBatchStart.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("automatic" as const)),
  ),
  afterMergeCommand: MergeQueueSettings.afterMergeCommand.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
  ),
  mergeBatchMinutes: MergeQueueSettings.mergeBatchMinutes.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(15)),
  ),
  mergeBatchTriggerSessions: MergeQueueSettings.mergeBatchTriggerSessions.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(5)),
  ),
  mergeCheckTimeoutSeconds: MergeQueueSettings.mergeCheckTimeoutSeconds.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(3_600)),
  ),
  /** Absent uses the application's `mergeQueueModel`. */
  mergeQueueModel: Schema.optionalKey(MergeQueueModelChoice),
  worktreeSetupInstructions: boundedString(16_384).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
  ),
  /** Coding Project Sessions only. Existing user text stays in this field. */
  customInstructions: boundedString(16_384).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  /** Only this registered project’s permanent Project Chat. Never inferred from session guidance. */
  projectChatInstructions: boundedString(16_384).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
  ),
  icon: Schema.optionalKey(ProjectIcon),
});

export interface ProjectSettings extends Schema.Schema.Type<typeof ProjectSettings> {}

export const SessionLabelColor = Schema.Literals(SESSION_LABEL_COLORS);
export type SessionLabelColor = typeof SessionLabelColor.Type;

export const PROJECT_WORKFLOW_SESSION_DESCRIPTION_MAX_LENGTH = 560;

export const SessionLabel = Schema.Struct({
  id: Schema.String.check(Schema.isUUID(4)),
  name: Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(40)),
  color: SessionLabelColor,
});
export interface SessionLabel extends Schema.Schema.Type<typeof SessionLabel> {}

const ProjectWorkflowAssignment = Schema.Struct({
  sessionId: nonEmptyBoundedString(256),
  labelIds: boundedArray(Schema.String.check(Schema.isUUID(4)), 100).check(Schema.isUnique()),
});
export const ProjectWorkflowSessionDetails = Schema.Struct({
  sessionId: nonEmptyBoundedString(256),
  model: Schema.optionalKey(
    Schema.Struct({
      provider: nonEmptyBoundedString(256),
      modelId: nonEmptyBoundedString(512),
      name: Schema.optionalKey(nonEmptyBoundedString(1_024)),
    }),
  ),
  description: Schema.optionalKey(
    Schema.String.check(
      Schema.isTrimmed(),
      Schema.isMinLength(1),
      Schema.isMaxLength(PROJECT_WORKFLOW_SESSION_DESCRIPTION_MAX_LENGTH),
    ),
  ),
});
export interface ProjectWorkflowSessionDetails extends Schema.Schema.Type<
  typeof ProjectWorkflowSessionDetails
> {}

export const ProjectWorkflow = Schema.Struct({
  labels: boundedArray(SessionLabel, 100),
  assignments: boundedArray(ProjectWorkflowAssignment, 10_000),
  sessionDetails: boundedArray(ProjectWorkflowSessionDetails, 10_000),
}).check(
  Schema.makeFilter(
    (workflow) => {
      const ids = workflow.labels.map((label) => label.id);
      return (
        new Set(ids).size === ids.length &&
        new Set(workflow.assignments.map((assignment) => assignment.sessionId)).size ===
          workflow.assignments.length &&
        new Set(workflow.sessionDetails.map((details) => details.sessionId)).size ===
          workflow.sessionDetails.length
      );
    },
    { expected: "a valid project workflow with unique label identities and session records" },
  ),
);
export interface ProjectWorkflow extends Schema.Schema.Type<typeof ProjectWorkflow> {}

const defaultGlobalSessionLabels = (): ReadonlyArray<SessionLabel> => [
  { id: "00000000-0000-4000-8000-000000000001", name: "Feature", color: "blue" },
  { id: "00000000-0000-4000-8000-000000000002", name: "Bug", color: "rose" },
  { id: "00000000-0000-4000-8000-000000000003", name: "Maintenance", color: "amber" },
  { id: "00000000-0000-4000-8000-000000000004", name: "Architecture", color: "violet" },
  { id: "00000000-0000-4000-8000-000000000005", name: "UI", color: "pink" },
  { id: "00000000-0000-4000-8000-000000000006", name: "Data", color: "cyan" },
  { id: "00000000-0000-4000-8000-000000000007", name: "Infrastructure", color: "orange" },
  { id: "00000000-0000-4000-8000-000000000008", name: "Documentation", color: "mint" },
  { id: "00000000-0000-4000-8000-000000000009", name: "Testing", color: "green" },
  { id: "00000000-0000-4000-8000-000000000010", name: "Tooling", color: "indigo" },
];

export const defaultProjectWorkflow = (): ProjectWorkflow => ({
  labels: [],
  assignments: [],
  sessionDetails: [],
});

const SessionLabelMutationInput = Schema.Struct({
  id: SessionLabel.fields.id,
  name: boundedString(256),
  color: SessionLabelColor,
});

export const SessionLabelMutation = Schema.TaggedUnion({
  AddLabel: { label: SessionLabelMutationInput },
  UpdateLabel: {
    labelId: SessionLabel.fields.id,
    name: Schema.optionalKey(boundedString(256)),
    color: Schema.optionalKey(SessionLabelColor),
  },
  MoveLabel: {
    labelId: SessionLabel.fields.id,
    index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(99)),
  },
  DeleteLabel: { labelId: SessionLabel.fields.id },
});
export type SessionLabelMutation = typeof SessionLabelMutation.Type;

export const defaultProjectSettings = (): ProjectSettings => ({
  worktreeCreateCommand: "",
  worktreeSetupCommands: "",
  worktreeRemoveCommand: "",
  worktreeCommandTimeoutSeconds: 0,
  worktreeLanding: "merge",
  mergeQueueEnabled: true,
  mergeCheckCommand: "",
  mergeBatchStart: "automatic",
  afterMergeCommand: "",
  mergeBatchMinutes: 15,
  mergeBatchTriggerSessions: 5,
  mergeCheckTimeoutSeconds: 3_600,
  worktreeSetupInstructions: "",
  customInstructions: "",
  projectChatInstructions: "",
});

/** A preset that replaces the go-to default until it expires, or until the user removes it. */
export const TemporaryModelDefault = Schema.Struct({
  presetId: Schema.String.check(Schema.isUUID(4)),
  until: Schema.optionalKey(IsoTimestamp),
});
export interface TemporaryModelDefault extends Schema.Schema.Type<typeof TemporaryModelDefault> {}

export const ProjectRecord = Schema.Struct({
  path: nonEmptyBoundedString(4_096),
  name: nonEmptyBoundedString(512),
  addedAt: IsoTimestamp,
  lastOpenedAt: IsoTimestamp,
  settings: Schema.optionalKey(ProjectSettings),
  /** User-owned: whether finished delegated work lands by itself. Absent is off. */
  autoMergeEnabled: Schema.optionalKey(Schema.Boolean),
  /** User-owned: the session that decides what this project's merge queue merges and when. Absent,
   * the queue's timer does. */
  mergeManagerSessionId: Schema.optionalKey(nonEmptyBoundedString(256)),
  workflow: Schema.optionalKey(ProjectWorkflow),
  todos: Schema.optionalKey(ProjectTodos),
  todoRecommendations: Schema.optionalKey(TodoRecommendations),
});

const SessionIds = boundedArray(boundedString(256), 10_000).check(Schema.isUnique());

const RendererApplicationFields = {
  projects: boundedArray(ProjectRecord, 200),
  globalSessionLabels: boundedArray(SessionLabel, 100),
  unreadSessionIds: SessionIds,
  fastModeSessionIds: SessionIds,
  utilityModel: Schema.optionalKey(UtilityModel),
  /** Answers memory.recall. Absent means the utility model. */
  memoryRecallModel: Schema.optionalKey(UtilityModel),
  /** Absent means off: a pause in voice mode always lasts as long as the user has set. */
  speechEndModel: Schema.optionalKey(SpeechEndModel),
  /** Runs the sessions that merge queues start, in projects without a choice of their own. Absent
   * starts them like any new session. */
  mergeQueueModel: Schema.optionalKey(MergeQueueModelChoice),
  nonChatModelPreferences: Schema.optionalKey(NonChatModelPreferences),
  leftToolbar: Schema.optionalKey(LeftToolbarPreferences),
  /** Where builds before appearance.json kept it. Only its migration reads it. */
  todoListLayout: Schema.optionalKey(TodoListLayout),
  vscodeServerPath: Schema.optionalKey(boundedString(4_096)),
  /** The home page for all projects. Empty or absent uses Google. */
  browserHomeUrl: Schema.optionalKey(BrowserHomeAddress),
  /** Favorites shown in every project. */
  browserFavorites: Schema.optionalKey(BrowserFavorites),
  modelPresets: boundedArray(ModelPreset, 100),
  /** The go-to default. Temporary defaults apply before it. */
  defaultModelPresetId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
  /** Newest first. Expired entries are ignored, and dropped by the next change. */
  temporaryModelDefaults: Schema.optionalKey(boundedArray(TemporaryModelDefault, 100)),
  cakePrompts: CakePromptOverrides,
  // Older installations only opted into speech cleanup, not rewriting typed prompts.
  postProcessPromptsOnSend: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
  keepAwakeWhileAgentsWork: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true)),
  ),
  resourceAlerts: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  dictationCleanupMinimumCharacters: DictationCleanupMinimumCharacters.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_DICTATION_CLEANUP_MINIMUM_CHARACTERS)),
  ),
  cakeChatPreferences: Schema.optionalKey(CakeChatPreferences),
  /** Retired preference data, retained verbatim on application document saves. */
  assistantPreferences: Schema.optionalKey(CakeChatPreferences),
  /** Global Cake Chat's own to-do list, separate from every Project's list. */
  cakeChatTodos: Schema.optionalKey(ProjectTodos),
  globalCustomInstructions: boundedString(16_384).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
  ),
  widgetAttachments: boundedArray(WidgetAttachment, 500).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  userSessionInstructions: boundedString(16_384).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
  ),
  delegatedSessionInstructions: boundedString(16_384).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
  ),
  sessionPlugins: boundedArray(SessionPlugin, 500),
  sessionPluginSharedState: boundedArray(SessionPluginSharedState, 2_000),
};

const rendererState = Schema.Struct(RendererApplicationFields);
const validApplication = Schema.makeFilter<typeof rendererState.Type>(
  (state) => {
    const projectPaths = state.projects.map((project) => project.path);
    const presetIds = state.modelPresets.map((preset) => preset.id);
    const globalLabelIds = state.globalSessionLabels.map((label) => label.id);
    const temporaryIds = (state.temporaryModelDefaults ?? []).map((entry) => entry.presetId);
    return (
      new Set(projectPaths).size === projectPaths.length &&
      new Set(presetIds).size === presetIds.length &&
      new Set(globalLabelIds).size === globalLabelIds.length &&
      state.projects.every((project) => {
        const workflow = project.workflow ?? defaultProjectWorkflow();
        const availableLabelIds = [...globalLabelIds, ...workflow.labels.map((label) => label.id)];
        return (
          workflow.labels.every((label) => !globalLabelIds.includes(label.id)) &&
          workflow.assignments.every((assignment) =>
            assignment.labelIds.every((labelId) => availableLabelIds.includes(labelId)),
          )
        );
      }) &&
      (state.defaultModelPresetId === undefined ||
        presetIds.includes(state.defaultModelPresetId)) &&
      new Set(temporaryIds).size === temporaryIds.length &&
      temporaryIds.every((id) => presetIds.includes(id)) &&
      new Set(state.widgetAttachments.map((attachment) => attachment.id)).size ===
        state.widgetAttachments.length &&
      new Set(state.sessionPlugins.map((plugin) => `${plugin.sessionId}\u0000${plugin.id}`))
        .size === state.sessionPlugins.length &&
      new Set(state.sessionPluginSharedState.map((entry) => `${entry.sessionId}\u0000${entry.key}`))
        .size === state.sessionPluginSharedState.length
    );
  },
  {
    expected: "unique Project, Model Preset, and session-label identities with valid references",
  },
);

/** Broad renderer projection of current main-owned application state. */
export const RendererApplicationState = rendererState.check(validApplication);

export const RendererApplicationProjection = Schema.Struct({
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  state: RendererApplicationState,
});

/** Current main-owned Application value. Storage envelope versioning is separate. */
export const ApplicationState = Schema.Struct({
  ...RendererApplicationFields,
  /** Only on disk and in main. Committed with removal, before changing chat memory. */
  pendingTodoDeletions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        scope: Schema.NonEmptyString,
        id: ProjectTodo.fields.id,
        /** Only retained for creation of the replacement topic. Null means erase. */
        topicTitle: Schema.NullOr(ProjectTodo.fields.title),
        delegated: Schema.Array(Schema.NonEmptyString),
        deletedAt: Schema.Int,
      }),
    ),
  ),
}).check(validApplication);

export interface ApplicationState extends Schema.Schema.Type<typeof ApplicationState> {}
export interface RendererApplicationState extends Schema.Schema.Type<
  typeof RendererApplicationState
> {}
export interface RendererApplicationProjection extends Schema.Schema.Type<
  typeof RendererApplicationProjection
> {}
export interface ProjectRecord extends Schema.Schema.Type<typeof ProjectRecord> {}
export interface UtilityModel extends Schema.Schema.Type<typeof UtilityModel> {}
export interface ModelPreset extends Schema.Schema.Type<typeof ModelPreset> {}

export const defaultApplicationState = (): ApplicationState => ({
  projects: [],
  globalSessionLabels: [...defaultGlobalSessionLabels()],
  unreadSessionIds: [],
  fastModeSessionIds: [],
  modelPresets: [],
  cakePrompts: {},
  postProcessPromptsOnSend: false,
  keepAwakeWhileAgentsWork: true,
  resourceAlerts: true,
  dictationCleanupMinimumCharacters: DEFAULT_DICTATION_CLEANUP_MINIMUM_CHARACTERS,
  globalCustomInstructions: "",
  widgetAttachments: [],
  userSessionInstructions: "",
  delegatedSessionInstructions: "",
  sessionPlugins: [],
  sessionPluginSharedState: [],
});
