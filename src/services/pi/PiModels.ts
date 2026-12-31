import { type Cause, Context, Effect, Layer, Schema, SchemaIssue, Stream } from "effect";
import type {
  AuthenticationInteraction as PiProviderAuthInteraction,
  ModelSelection as NativeSelection,
} from "../../integration-sdk";
import {
  ChatCompletionInput,
  ModelSelection,
  PiModel,
  PiNonChatModel,
  PiModelCatalogError,
  PiModelCompletionError,
  PiProviderAuthError,
  UnauthenticatedPiModelError,
  UnavailablePiModelError,
  UnknownPiModelError,
  UnsupportedFastModeError,
  UnsupportedThinkingLevelError,
  UtilityCompletionInput,
  type BoundedCompletionInput as BoundedCompletionInputValue,
  type ModelSelection as ModelSelectionValue,
  type PiModelResolutionError,
} from "../../contracts/pi/model-data";

import type { IntegrationImage } from "../../integration-sdk";
import type { NonChatModelReference } from "../../contracts/models/non-chat-model-data";
import { piSdkError, type PiSdkError } from "./PiSdkError";
import type {
  ProviderRequestObservation,
  ProviderUsageObservation,
} from "../../contracts/pi/request-observation";

/** Paths and failed checks only. Schema decoding never reports input values here,
 * so prompt and context text cannot reach logs or error messages. */
const issueFormatter = SchemaIssue.makeFormatterStandardSchemaV1();
const describeIssues = (issue: SchemaIssue.Issue) =>
  issueFormatter(issue)
    .issues.map(({ path, message }) => `${message} at ${JSON.stringify(path ?? [])}`)
    .join("; ");

type ModelDefaults = () => Effect.Effect<NativeSelection | undefined>;

export interface PiModelsAdapter {
  readonly defaults?: ModelDefaults;
  readonly loadCatalog: () => Effect.Effect<unknown, PiSdkError>;
  readonly loadNonChatCatalog: () => Effect.Effect<unknown, PiSdkError>;
  readonly refreshCatalog: () => Effect.Effect<void, PiSdkError>;
  readonly refreshStaleCatalog?: (
    providers?: readonly string[],
  ) => Effect.Effect<void, PiSdkError | Cause.TimeoutError>;
  readonly catalogChanges?: () => Stream.Stream<void>;
  readonly login: (
    provider: string,
    authType: "api_key" | "oauth",
    interaction: PiProviderAuthInteraction,
  ) => Effect.Effect<void, PiSdkError>;
  /** Refuses with its own error when Cake does not manage the credential. */
  readonly logout: (provider: string) => Effect.Effect<void, PiSdkError | PiProviderAuthError>;
  readonly complete: (
    input: BoundedCompletionInputValue,
    observeRequest?: ProviderRequestObservation,
    observeUsage?: ProviderUsageObservation,
  ) => Effect.Effect<string, PiSdkError | PiModelCompletionError>;
  readonly generateImage?: PiModels["Service"]["generateImage"];
  readonly classify?: PiModels["Service"]["classify"];
}

/** Asks a classifier for one of several choices. */
export interface ClassificationInput {
  readonly model: NonChatModelReference;
  readonly state: Readonly<Record<string, string>>;
  readonly instructions: string;
  /** What each choice means. */
  readonly choices: Readonly<Record<string, string>>;
}
export interface Classification {
  readonly choice: string;
  /** From 0 to 1 for each choice. */
  readonly probabilities: Readonly<Record<string, number>>;
}

export class PiModels extends Context.Service<
  PiModels,
  {
    readonly defaults?: ModelDefaults;
    readonly list: () => Effect.Effect<ReadonlyArray<PiModel>, PiModelCatalogError>;
    readonly listNonChat: () => Effect.Effect<ReadonlyArray<PiNonChatModel>, PiModelCatalogError>;
    /** The user's refresh: always asks the network. The caller announces the result. */
    readonly refreshCatalog: () => Effect.Effect<void, PiModelCatalogError>;
    /** Background refresh: asks the network only for providers Pi considers stale. */
    readonly refreshStaleCatalog: (
      providers?: readonly string[],
    ) => Effect.Effect<void, PiModelCatalogError>;
    /** Catalog changes no caller asked for: background refreshes, and Pi's files changing on disk. */
    readonly catalogChanges: () => Stream.Stream<void>;
    readonly login: (
      provider: string,
      authType: "api_key" | "oauth",
      interaction: PiProviderAuthInteraction,
    ) => Effect.Effect<void, PiProviderAuthError>;
    readonly logout: (provider: string) => Effect.Effect<void, PiProviderAuthError>;
    readonly resolve: (
      selection: ModelSelectionValue,
      catalog?: readonly PiModel[],
    ) => Effect.Effect<ModelSelectionValue, PiModelCatalogError | PiModelResolutionError>;
    readonly complete: (
      input: BoundedCompletionInputValue,
      observeRequest?: ProviderRequestObservation,
      observeUsage?: ProviderUsageObservation,
    ) => Effect.Effect<
      string,
      PiModelCatalogError | PiModelResolutionError | PiModelCompletionError
    >;
    /** One request to the provider, billed by it. Never repeated here. */
    readonly generateImage: (
      model: NonChatModelReference,
      prompt: string,
    ) => Effect.Effect<IntegrationImage, PiSdkError>;
    /** One request to the provider, billed by it. Never repeated here. */
    readonly classify: (
      input: ClassificationInput,
    ) => Effect.Effect<Classification, PiModelCompletionError>;
  }
>()("cake/services/pi/PiModels") {}

export const makePiModels = (adapter: PiModelsAdapter): PiModels["Service"] => {
  const list = Effect.fn("PiModels.list")(function* () {
    const catalog = yield* adapter
      .loadCatalog()
      .pipe(
        Effect.mapError(
          (cause) => new PiModelCatalogError({ operation: "load", message: cause.message }),
        ),
      );
    return yield* Schema.decodeUnknownEffect(Schema.Array(PiModel))(catalog).pipe(
      Effect.mapError(
        (cause) => new PiModelCatalogError({ operation: "load", message: cause.message }),
      ),
    );
  });

  const listNonChat = Effect.fn("PiModels.listNonChat")(function* () {
    const catalog = yield* adapter
      .loadNonChatCatalog()
      .pipe(
        Effect.mapError(
          (cause) => new PiModelCatalogError({ operation: "load", message: cause.message }),
        ),
      );
    return yield* Schema.decodeUnknownEffect(Schema.Array(PiNonChatModel))(catalog).pipe(
      Effect.mapError(
        (cause) => new PiModelCatalogError({ operation: "load", message: cause.message }),
      ),
    );
  });

  const refreshError = Effect.mapError(
    (cause: PiSdkError | Cause.TimeoutError) =>
      new PiModelCatalogError({ operation: "refresh", message: cause.message }),
  );
  const refreshCatalog = Effect.fn("PiModels.refreshCatalog")(() =>
    adapter.refreshCatalog().pipe(refreshError),
  );
  const refreshStaleCatalog = Effect.fn("PiModels.refreshStaleCatalog")(
    (providers?: readonly string[]) =>
      (adapter.refreshStaleCatalog?.(providers) ?? Effect.void).pipe(refreshError),
  );

  const login = Effect.fn("PiModels.login")(
    (provider: string, authType: "api_key" | "oauth", interaction: PiProviderAuthInteraction) =>
      adapter.login(provider, authType, interaction).pipe(
        Effect.mapError(
          (cause) =>
            new PiProviderAuthError({
              operation: "login",
              provider,
              message: cause.message,
            }),
        ),
      ),
  );

  const logout = Effect.fn("PiModels.logout")((provider: string) =>
    adapter
      .logout(provider)
      .pipe(
        Effect.catchTag(
          "PiSdkError",
          (cause) =>
            new PiProviderAuthError({ operation: "logout", provider, message: cause.message }),
        ),
      ),
  );

  const resolve = Effect.fn("PiModels.resolve")(function* (
    selection: ModelSelectionValue,
    catalog?: readonly PiModel[],
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ModelSelection)(selection).pipe(
      Effect.mapError(
        () =>
          new UnknownPiModelError({
            provider: selection.provider,
            modelId: selection.modelId,
          }),
      ),
    );
    if ((decoded.integration ?? "pi") !== "pi" || !decoded.provider || !decoded.modelId)
      return yield* new UnknownPiModelError({
        provider: decoded.provider,
        modelId: decoded.modelId,
      });
    const models = catalog ?? (yield* list());
    const model = models.find(
      (candidate) => candidate.provider === decoded.provider && candidate.id === decoded.modelId,
    );
    if (!model)
      return yield* new UnknownPiModelError({
        provider: decoded.provider,
        modelId: decoded.modelId,
      });
    if (!model.authenticated)
      return yield* new UnauthenticatedPiModelError({
        provider: decoded.provider,
        modelId: decoded.modelId,
      });
    if (!model.available)
      return yield* new UnavailablePiModelError({
        provider: decoded.provider,
        modelId: decoded.modelId,
      });
    if (!model.supportedThinkingLevels.includes(decoded.thinkingLevel))
      return yield* new UnsupportedThinkingLevelError({
        provider: decoded.provider,
        modelId: decoded.modelId,
        thinkingLevel: decoded.thinkingLevel,
        supportedThinkingLevels: model.supportedThinkingLevels,
      });
    if (decoded.fastMode && !model.fastMode)
      return yield* new UnsupportedFastModeError({
        provider: decoded.provider,
        modelId: decoded.modelId,
      });
    return decoded;
  });

  const complete = Effect.fn("PiModels.complete")(function* (
    input: BoundedCompletionInputValue,
    observeRequest?: ProviderRequestObservation,
    observeUsage?: ProviderUsageObservation,
  ) {
    const kind = input.chat === undefined ? "utility" : "chat";
    const decoded = yield* Schema.decodeUnknownEffect(
      kind === "chat" ? ChatCompletionInput : UtilityCompletionInput,
    )(input).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Cake built an invalid model completion request", {
          kind,
          issues: describeIssues(error.issue),
        }),
      ),
      Effect.mapError(
        (error) =>
          new PiModelCompletionError({
            message: `Cake built an invalid ${kind} completion request: ${describeIssues(error.issue)}`,
            category: "invalid-request",
          }),
      ),
    );
    yield* resolve(decoded.selection);
    const completion = adapter
      .complete(decoded, observeRequest, observeUsage)
      .pipe(
        Effect.catchTag(
          "PiSdkError",
          (cause) =>
            new PiModelCompletionError({ message: cause.message, category: "completion-failed" }),
        ),
      );
    const text = yield* decoded.timeoutMs === undefined
      ? completion
      : completion.pipe(
          Effect.timeout(decoded.timeoutMs),
          Effect.catchTag(
            "TimeoutError",
            () =>
              new PiModelCompletionError({
                message: "Bounded model completion timed out",
                category: "transient",
              }),
          ),
        );
    if (decoded.chat && text.length > decoded.maximumOutputCharacters)
      return yield* new PiModelCompletionError({
        message: "Memory completion exceeded its transport output limit",
        category: "output-limit",
      });
    return text.slice(0, decoded.maximumOutputCharacters);
  });

  return PiModels.of({
    ...(adapter.defaults ? { defaults: adapter.defaults } : null),
    list,
    listNonChat,
    refreshCatalog,
    refreshStaleCatalog,
    catalogChanges: adapter.catalogChanges ?? (() => Stream.empty),
    login,
    logout,
    resolve,
    complete,
    generateImage:
      adapter.generateImage ??
      (() => Effect.fail(piSdkError("generateImage")("Pi cannot make images here"))),
    classify:
      adapter.classify ??
      (() =>
        Effect.fail(
          new PiModelCompletionError({
            message: "Pi cannot use classifiers here",
            category: "configuration",
          }),
        )),
  });
};

export const makePiModelsLayer = (adapter: PiModelsAdapter) =>
  Layer.succeed(PiModels)(makePiModels(adapter));
