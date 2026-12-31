import type { SpeechEndModel } from "../../contracts/dictation/speech-end";
import { DateTime, Effect, Schema, Struct } from "effect";
import type { MergeQueueModelChoice } from "../../contracts/model-presets/cake-model-selection";
import { isRetiredModel, retiredModelMessage } from "../../contracts/model-presets/retired-model";
import {
  changeLeftToolbarPreferences,
  type LeftToolbarChange,
} from "../../utils/left-toolbar-preferences";
import { normalizeCakePromptOverrides } from "../../contracts/application/cake-prompt-defaults";
import { type CakePromptOverrides } from "../../contracts/application/cake-prompt-data";
import {
  ApplicationState as ApplicationStateSchema,
  type ApplicationState,
  defaultProjectWorkflow,
  type ProjectSettings,
  type SessionLabel,
  type ProjectWorkflow,
  type SessionLabelMutation,
  type ProjectWorkflowSessionDetails,
  type UtilityModel,
  type CakeChatPreferences,
} from "../../contracts/application/application-data";
import { browserHomeProblem } from "../../contracts/browser/browser-address";
import { validateSessionLabelName } from "../../utils/session-label-name";
import { defaultCakeChatPreferences } from "../../contracts/cake-chats/cake-chat-preferences";
import type { CakeChatInstructionsUpdate } from "../../contracts/cake-chats/cake-chat-instructions";
import { managedSettingsProblem } from "../worktrees/mergeQueuePolicy";
import { mergeQueueModelProblem, projectMergeModelProblem } from "../worktrees/mergeQueueModel";
import { ApplicationState as ApplicationStateOwner } from "../../services/storage/ApplicationState";

class ApplicationPolicyError extends Schema.TaggedError<ApplicationPolicyError>()(
  "ApplicationPolicyError",
  { message: Schema.String },
) {}

const unique = (values: ReadonlyArray<string>): ReadonlyArray<string> => [...new Set(values)];

const validate = Effect.fn("Application.validate")((state: ApplicationState) =>
  Schema.decodeUnknownEffect(ApplicationStateSchema)(state).pipe(
    Effect.mapError((cause) => new ApplicationPolicyError({ message: cause.message })),
  ),
);

const update = Effect.fn("Application.update")(function* (
  transition: (current: ApplicationState) => ApplicationState,
) {
  const owner = yield* ApplicationStateOwner;
  return yield* owner.transact((current) => validate(transition(current)));
});

export const initialize = Effect.fn("Application.initialize")(function* () {
  const owner = yield* ApplicationStateOwner;
  return yield* owner.initialize();
});

export const getState = Effect.fn("Application.getState")(function* () {
  const owner = yield* ApplicationStateOwner;
  return yield* owner.current();
});

export const observeState = Effect.fn("Application.observeState")(function* () {
  const owner = yield* ApplicationStateOwner;
  return owner.changes();
});

export const upsertProject = Effect.fn("Application.upsertProject")(function* (
  path: string,
  defaultName: string,
  settings?: ProjectSettings,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const owner = yield* ApplicationStateOwner;
  return yield* owner.transact((current) => {
    const existing = current.projects.find((project) => project.path === path);
    if (existing)
      return validate({
        ...current,
        projects: current.projects.map((project) =>
          project.path === path ? { ...project, lastOpenedAt: now } : project,
        ),
      });
    if (current.projects.length >= 200)
      return Effect.fail(new ApplicationPolicyError({ message: "Project registry is full" }));
    return validate({
      ...current,
      projects: [
        {
          path,
          name: defaultName,
          addedAt: now,
          lastOpenedAt: now,
          ...(settings ? { settings } : undefined),
        },
        ...current.projects,
      ],
    });
  });
});

export const touchProject = Effect.fn("Application.touchProject")(function* (
  path: string,
  at?: string,
) {
  const touchedAt = at ?? DateTime.formatIso(yield* DateTime.now);
  return yield* update((current) => ({
    ...current,
    projects: current.projects.map((project) =>
      project.path === path ? { ...project, lastOpenedAt: touchedAt } : project,
    ),
  }));
});

export const renameProject = Effect.fn("Application.renameProject")(function* (
  path: string,
  name: string,
) {
  const nextName = name.trim().slice(0, 512);
  return yield* update((current) => ({
    ...current,
    projects: current.projects.map((project) =>
      project.path === path && nextName ? { ...project, name: nextName } : project,
    ),
  }));
});

export const setLeftToolbarPreferences = Effect.fn("Application.setLeftToolbarPreferences")(
  function* (change: LeftToolbarChange) {
    return yield* update((current) => ({
      ...current,
      leftToolbar: changeLeftToolbarPreferences(current.leftToolbar, change),
    }));
  },
);

export const setCakeChatPreferences = Effect.fn("Application.setCakeChatPreferences")(function* (
  preferences: CakeChatPreferences,
) {
  return yield* updateCakeChatPreferences(() => preferences);
});

/** Change part of the Cake Chat preferences without replacing fields edited elsewhere. */
export const updateCakeChatPreferences = Effect.fn("Application.updateCakeChatPreferences")(
  function* (change: (current: CakeChatPreferences) => CakeChatPreferences) {
    const owner = yield* ApplicationStateOwner;
    return yield* owner.transact((current) => {
      const previous = current.cakeChatPreferences ?? defaultCakeChatPreferences();
      const next = change(previous);
      return validate({ ...current, cakeChatPreferences: next });
    });
  },
);

export const getCakeChatInstructions = Effect.fn("Application.getCakeChatInstructions")(
  function* () {
    const owner = yield* ApplicationStateOwner;
    return { instructions: (yield* owner.current()).cakeChatPreferences?.instructions ?? "" };
  },
);

export const updateCakeChatInstructions = Effect.fn("Application.updateCakeChatInstructions")(
  function* (input: CakeChatInstructionsUpdate) {
    const owner = yield* ApplicationStateOwner;
    const state = yield* owner.transact((current) => {
      const preferences = current.cakeChatPreferences ?? defaultCakeChatPreferences();
      if (preferences.instructions !== input.expectedInstructions)
        return Effect.fail(
          new ApplicationPolicyError({
            message:
              "Cake Chat instructions changed. Read them again, merge your changes, and retry.",
          }),
        );
      return validate({
        ...current,
        cakeChatPreferences: { ...preferences, instructions: input.instructions },
      });
    });
    return { instructions: state.cakeChatPreferences?.instructions ?? "" };
  },
);

export const setGlobalCustomInstructions = Effect.fn("Application.setGlobalCustomInstructions")(
  function* (instructions: string) {
    return yield* update((current) => ({
      ...current,
      globalCustomInstructions: instructions.trim(),
    }));
  },
);

/** Update only the selected scope; preserve global guidance and concurrent preferences. */
export const setSessionInstructions = Effect.fn("Application.setSessionInstructions")(function* (
  scope: "user" | "delegated",
  instructions: string,
) {
  return yield* update((current) => ({
    ...current,
    [scope === "user" ? "userSessionInstructions" : "delegatedSessionInstructions"]:
      instructions.trim(),
  }));
});

export const setProjectSettings = Effect.fn("Application.setProjectSettings")(function* (
  path: string,
  settings: ProjectSettings,
  name?: string,
) {
  const owner = yield* ApplicationStateOwner;
  return yield* owner.transact((current) => {
    const project = current.projects.find((item) => item.path === path);
    const saved = project?.settings;
    const home = settings.browserDefaultUrl ?? "";
    // An address saved before addresses were checked must not block other changes.
    const problem =
      managedSettingsProblem(project, settings, "user") ??
      projectMergeModelProblem(project, settings, current) ??
      (home === (saved?.browserDefaultUrl ?? "") ? undefined : browserHomeProblem(home));
    if (problem) return Effect.fail(new ApplicationPolicyError({ message: problem }));
    // Project settings has no favorites control, so it leaves them out and keeps the saved list.
    const browserFavorites = settings.browserFavorites ?? saved?.browserFavorites;
    return validate({
      ...current,
      projects: current.projects.map((project) =>
        project.path === path
          ? {
              ...project,
              settings: { ...settings, ...(browserFavorites && { browserFavorites }) },
              ...(name?.trim() ? { name: name.trim() } : undefined),
            }
          : project,
      ),
    });
  });
});

const mutateWorkflowValue = Effect.fn("Application.mutateWorkflowValue")(function* (
  workflow: ProjectWorkflow,
  otherLabels: ReadonlyArray<SessionLabel>,
  mutation:
    | SessionLabelMutation
    | {
        readonly _tag: "SetSessionLabels";
        readonly sessionId: string;
        readonly labelIds: ReadonlyArray<string>;
      }
    | { readonly _tag: "SetSessionDetails"; readonly details: ProjectWorkflowSessionDetails },
) {
  if (mutation._tag === "AddLabel") {
    if (workflow.labels.length >= 100)
      return yield* new ApplicationPolicyError({
        message: "A label list can contain at most 100 labels",
      });
    const validation = validateSessionLabelName(mutation.label.name);
    if (!validation.ok) return yield* new ApplicationPolicyError({ message: validation.message });
    return {
      ...workflow,
      labels: [...workflow.labels, { ...mutation.label, name: validation.name }],
    };
  }
  if (mutation._tag === "SetSessionDetails")
    return {
      ...workflow,
      sessionDetails: [
        ...workflow.sessionDetails.filter(
          (details) => details.sessionId !== mutation.details.sessionId,
        ),
        mutation.details,
      ],
    };
  if (mutation._tag === "SetSessionLabels") {
    const labelIds = unique(mutation.labelIds);
    const availableIds = new Set([...otherLabels, ...workflow.labels].map((label) => label.id));
    if (labelIds.some((labelId) => !availableIds.has(labelId)))
      return yield* new ApplicationPolicyError({ message: "A selected label no longer exists" });
    const assignments = workflow.assignments.filter(
      (assignment) => assignment.sessionId !== mutation.sessionId,
    );
    if (labelIds.length > 0) assignments.push({ sessionId: mutation.sessionId, labelIds });
    return { ...workflow, assignments };
  }
  const labelIndex = workflow.labels.findIndex((label) => label.id === mutation.labelId);
  if (labelIndex < 0)
    return yield* new ApplicationPolicyError({ message: "That label no longer exists" });
  if (mutation._tag === "UpdateLabel") {
    const name = mutation.name === undefined ? undefined : validateSessionLabelName(mutation.name);
    if (name && !name.ok) return yield* new ApplicationPolicyError({ message: name.message });
    return {
      ...workflow,
      labels: workflow.labels.map((label, index) =>
        index === labelIndex
          ? {
              ...label,
              ...(name === undefined ? undefined : { name: name.name }),
              ...(mutation.color === undefined ? undefined : { color: mutation.color }),
            }
          : label,
      ),
    };
  }
  if (mutation._tag === "MoveLabel") {
    const labels = [...workflow.labels];
    const label = labels[labelIndex];
    if (!label)
      return yield* new ApplicationPolicyError({ message: "That label no longer exists" });
    labels.splice(labelIndex, 1);
    labels.splice(Math.min(mutation.index, labels.length), 0, label);
    return { ...workflow, labels };
  }
  if (mutation._tag === "DeleteLabel")
    return {
      ...workflow,
      labels: workflow.labels.filter((label) => label.id !== mutation.labelId),
      assignments: workflow.assignments.flatMap((assignment) => {
        const labelIds = assignment.labelIds.filter((labelId) => labelId !== mutation.labelId);
        return labelIds.length > 0 ? [{ ...assignment, labelIds }] : [];
      }),
    };
  return workflow;
});

const mutateProjectWorkflowValue = Effect.fn("Application.mutateProjectWorkflowValue")(function* (
  path: string,
  mutation:
    | SessionLabelMutation
    | {
        readonly _tag: "SetSessionLabels";
        readonly sessionId: string;
        readonly labelIds: ReadonlyArray<string>;
      }
    | { readonly _tag: "SetSessionDetails"; readonly details: ProjectWorkflowSessionDetails },
) {
  const owner = yield* ApplicationStateOwner;
  const state = yield* owner.transact((current) => {
    const project = current.projects.find((candidate) => candidate.path === path);
    if (!project)
      return Effect.fail(new ApplicationPolicyError({ message: "That Project is not registered" }));
    return Effect.gen(function* () {
      const workflow = yield* mutateWorkflowValue(
        project.workflow ?? defaultProjectWorkflow(),
        current.globalSessionLabels,
        mutation,
      );
      return yield* validate({
        ...current,
        projects: current.projects.map((candidate) =>
          candidate.path === path ? { ...candidate, workflow } : candidate,
        ),
      });
    });
  });
  return (
    state.projects.find((project) => project.path === path)?.workflow ?? defaultProjectWorkflow()
  );
});

export const mutateProjectWorkflow = Effect.fn("Application.mutateProjectWorkflow")(
  (path: string, mutation: SessionLabelMutation) => mutateProjectWorkflowValue(path, mutation),
);

export const mutateGlobalSessionLabels = Effect.fn("Application.mutateGlobalSessionLabels")(
  function* (mutation: SessionLabelMutation) {
    const owner = yield* ApplicationStateOwner;
    return yield* owner.transact((current) => {
      const workflow: ProjectWorkflow = {
        labels: current.globalSessionLabels,
        assignments: [],
        sessionDetails: [],
      };
      return Effect.gen(function* () {
        const allProjectLabels = current.projects.flatMap(
          (project) => project.workflow?.labels ?? [],
        );
        const labels = yield* mutateWorkflowValue(workflow, allProjectLabels, mutation).pipe(
          Effect.map((updated) => updated.labels),
        );
        return yield* validate({
          ...current,
          globalSessionLabels: labels,
          projects:
            mutation._tag === "DeleteLabel"
              ? current.projects.map((project) =>
                  project.workflow
                    ? {
                        ...project,
                        workflow: {
                          ...project.workflow,
                          assignments: project.workflow.assignments.flatMap((assignment) => {
                            const labelIds = assignment.labelIds.filter(
                              (labelId) => labelId !== mutation.labelId,
                            );
                            return labelIds.length > 0 ? [{ ...assignment, labelIds }] : [];
                          }),
                        },
                      }
                    : project,
                )
              : current.projects,
        });
      });
    });
  },
);

export const setProjectSessionLabels = Effect.fn("Application.setProjectSessionLabels")(
  (path: string, sessionId: string, labelIds: ReadonlyArray<string>) =>
    mutateProjectWorkflowValue(path, { _tag: "SetSessionLabels", sessionId, labelIds }),
);

export const setProjectSessionLabelsIfUnlabelled = Effect.fn(
  "Application.setProjectSessionLabelsIfUnlabelled",
)(function* (path: string, sessionId: string, labelIds: ReadonlyArray<string>) {
  const owner = yield* ApplicationStateOwner;
  const state = yield* owner.transact((current) => {
    const project = current.projects.find((candidate) => candidate.path === path);
    if (!project)
      return Effect.fail(new ApplicationPolicyError({ message: "That Project is not registered" }));
    const workflow = project.workflow ?? defaultProjectWorkflow();
    const currentAssignment = workflow.assignments.find(
      (assignment) => assignment.sessionId === sessionId,
    );
    if (currentAssignment?.labelIds.length) return Effect.succeed(current);
    return Effect.gen(function* () {
      const updated = yield* mutateWorkflowValue(workflow, current.globalSessionLabels, {
        _tag: "SetSessionLabels",
        sessionId,
        labelIds,
      });
      return yield* validate({
        ...current,
        projects: current.projects.map((candidate) =>
          candidate.path === path ? { ...candidate, workflow: updated } : candidate,
        ),
      });
    });
  });
  return (
    state.projects.find((project) => project.path === path)?.workflow ?? defaultProjectWorkflow()
  );
});

export const setProjectWorkflowSessionDetails = Effect.fn(
  "Application.setProjectWorkflowSessionDetails",
)((path: string, details: ProjectWorkflowSessionDetails) =>
  mutateProjectWorkflowValue(path, { _tag: "SetSessionDetails", details }),
);

export const removeProject = Effect.fn("Application.removeProject")(function* (path: string) {
  return yield* update((current) => ({
    ...current,
    projects: current.projects.filter((project) => project.path !== path),
  }));
});

/** Customize one workflow prompt; null restores its default text. */
export const setCakePrompt = Effect.fn("Application.setCakePrompt")(function* (
  key: keyof CakePromptOverrides,
  value: string | null,
) {
  return yield* update((current) => ({
    ...current,
    cakePrompts: normalizeCakePromptOverrides({ ...current.cakePrompts, [key]: value ?? "" }),
  }));
});

export const setPostProcessPromptsOnSend = Effect.fn("Application.setPostProcessPromptsOnSend")(
  function* (postProcessPromptsOnSend: boolean) {
    return yield* update((current) => ({ ...current, postProcessPromptsOnSend }));
  },
);

export const setResourceAlerts = Effect.fn("Application.setResourceAlerts")(function* (
  resourceAlerts: boolean,
) {
  return yield* update((current) => ({ ...current, resourceAlerts }));
});

export const setKeepAwakeWhileAgentsWork = Effect.fn("Application.setKeepAwakeWhileAgentsWork")(
  function* (keepAwakeWhileAgentsWork: boolean) {
    return yield* update((current) => ({ ...current, keepAwakeWhileAgentsWork }));
  },
);

export const setCakePrompts = Effect.fn("Application.setCakePrompts")(function* (
  cakePrompts: CakePromptOverrides,
) {
  return yield* update((current) => ({
    ...current,
    cakePrompts: normalizeCakePromptOverrides(cakePrompts),
  }));
});

export const setDictationCleanupMinimumCharacters = Effect.fn(
  "Application.setDictationCleanupMinimumCharacters",
)(function* (dictationCleanupMinimumCharacters: number) {
  return yield* update((current) => ({ ...current, dictationCleanupMinimumCharacters }));
});

export const setUtilityModel = Effect.fn("Application.setUtilityModel")(function* (
  model: UtilityModel | undefined,
) {
  if (isRetiredModel(model))
    return yield* new ApplicationPolicyError({ message: retiredModelMessage });
  return yield* update((current) => {
    const withoutUtilityModel = { ...current };
    Reflect.deleteProperty(withoutUtilityModel, "utilityModel");
    return model === undefined
      ? withoutUtilityModel
      : { ...withoutUtilityModel, utilityModel: model };
  });
});

export const setMemoryRecallModel = Effect.fn("Application.setMemoryRecallModel")(function* (
  model: UtilityModel | undefined,
) {
  if (isRetiredModel(model))
    return yield* new ApplicationPolicyError({ message: retiredModelMessage });
  return yield* update((current) => ({
    ...Struct.omit(current, ["memoryRecallModel"]),
    ...(model ? { memoryRecallModel: model } : null),
  }));
});

export const setSpeechEndModel = Effect.fn("Application.setSpeechEndModel")(function* (
  model: SpeechEndModel | undefined,
) {
  if (isRetiredModel(model))
    return yield* new ApplicationPolicyError({ message: retiredModelMessage });
  return yield* update((current) => ({
    ...Struct.omit(current, ["speechEndModel"]),
    ...(model ? { speechEndModel: model } : null),
  }));
});

/** Choosing the default preset stores nothing: that is how every new session starts. */
export const setMergeQueueModel = Effect.fn("Application.setMergeQueueModel")(function* (
  choice: MergeQueueModelChoice,
) {
  const owner = yield* ApplicationStateOwner;
  return yield* owner.transact((current) => {
    const problem = mergeQueueModelProblem(choice, current);
    if (problem) return Effect.fail(new ApplicationPolicyError({ message: problem }));
    return validate({
      ...Struct.omit(current, ["mergeQueueModel"]),
      ...(choice.source === "default" ? null : { mergeQueueModel: choice }),
    });
  });
});

export const setVscodeServerPath = Effect.fn("Application.setVscodeServerPath")(function* (
  path: string | undefined,
) {
  return yield* update((current) => {
    const withoutVscodeServerPath = { ...current };
    Reflect.deleteProperty(withoutVscodeServerPath, "vscodeServerPath");
    const normalized = path?.trim();
    return normalized
      ? { ...withoutVscodeServerPath, vscodeServerPath: normalized }
      : withoutVscodeServerPath;
  });
});

export const setSessionFastMode = Effect.fn("Application.setSessionFastMode")(function* (
  sessionId: string,
  enabled: boolean,
) {
  return yield* update((current) => ({
    ...current,
    fastModeSessionIds: enabled
      ? unique([...current.fastModeSessionIds, sessionId])
      : current.fastModeSessionIds.filter((id) => id !== sessionId),
  }));
});

export const setSessionUnread = Effect.fn("Application.setSessionUnread")(function* (
  sessionId: string,
  unread: boolean,
) {
  return yield* update((current) => ({
    ...current,
    unreadSessionIds: unread
      ? unique([...current.unreadSessionIds, sessionId])
      : current.unreadSessionIds.filter((id) => id !== sessionId),
  }));
});

export const forgetProjectSessions = Effect.fn("Application.forgetProjectSessions")(function* (
  sessionIds: ReadonlyArray<string>,
) {
  const forgotten = new Set(sessionIds);
  return yield* update((current) => ({
    ...current,
    unreadSessionIds: current.unreadSessionIds.filter((id) => !forgotten.has(id)),
    fastModeSessionIds: current.fastModeSessionIds.filter((id) => !forgotten.has(id)),
    widgetAttachments: current.widgetAttachments.filter(
      (entry) => entry.target.kind !== "session" || !forgotten.has(entry.target.sessionId),
    ),
    sessionPlugins: current.sessionPlugins.filter((plugin) => !forgotten.has(plugin.sessionId)),
    sessionPluginSharedState: current.sessionPluginSharedState.filter(
      (entry) => !forgotten.has(entry.sessionId),
    ),
    projects: current.projects.map((project) =>
      project.workflow
        ? {
            ...project,
            workflow: {
              ...project.workflow,
              assignments: project.workflow.assignments.filter(
                (assignment) => !forgotten.has(assignment.sessionId),
              ),
              sessionDetails: project.workflow.sessionDetails.filter(
                (details) => !forgotten.has(details.sessionId),
              ),
            },
          }
        : project,
    ),
  }));
});
