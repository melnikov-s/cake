import {
  antigravityDesktopOnly,
  isAntigravityModel,
} from "../../contracts/model-presets/antigravity-model";
import { Context, Effect, Layer, Schema, SchemaIssue } from "effect";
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

export interface PiProviderAuthInteraction {
  readonly request: (input: {
    readonly kind: "confirm" | "text" | "secret" | "select" | "manual_code";
    readonly message: string;
    readonly placeholder?: string;
    readonly options?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
    readonly signal?: AbortSignal;
  }) => Promise<string | undefined>;
  readonly notify: (
    event:
      | { readonly type: "info"; readonly message: string }
      | { readonly type: "progress"; readonly message: string }
      | { readonly type: "auth_url"; readonly url: string; readonly instructions?: string }
      | {
          readonly type: "device_code";
          readonly verificationUri: string;
          readonly userCode: string;
        },
  ) => void;
}

export interface PiModelsAdapter {
  readonly loadCatalog: () => Effect.Effect<unknown, unknown>;
  readonly loadNonChatCatalog: () => Effect.Effect<unknown, unknown>;
  readonly refreshCatalog: () => Effect.Effect<void, unknown>;
  readonly login: (
    provider: string,
    authType: "api_key" | "oauth",
    interaction: PiProviderAuthInteraction,
  ) => Effect.Effect<void, unknown>;
  readonly logout: (provider: string) => Effect.Effect<void, unknown>;
  readonly complete: (
    input: BoundedCompletionInputValue,
    observeRequest?: ProviderRequestObservation,
    observeUsage?: ProviderUsageObservation,
  ) => Effect.Effect<string, unknown>;
}

export class PiModels extends Context.Service<
  PiModels,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<PiModel>, PiModelCatalogError>;
    readonly listNonChat: () => Effect.Effect<ReadonlyArray<PiNonChatModel>, PiModelCatalogError>;
    readonly refreshCatalog: () => Effect.Effect<void, PiModelCatalogError>;
    readonly login: (
      provider: string,
      authType: "api_key" | "oauth",
      interaction: PiProviderAuthInteraction,
    ) => Effect.Effect<void, PiProviderAuthError>;
    readonly logout: (provider: string) => Effect.Effect<void, PiProviderAuthError>;
    readonly resolve: (
      selection: ModelSelectionValue,
    ) => Effect.Effect<ModelSelectionValue, PiModelCatalogError | PiModelResolutionError>;
    readonly complete: (
      input: BoundedCompletionInputValue,
      observeRequest?: ProviderRequestObservation,
      observeUsage?: ProviderUsageObservation,
    ) => Effect.Effect<
      string,
      PiModelCatalogError | PiModelResolutionError | PiModelCompletionError
    >;
  }
>()("cake/services/pi/PiModels") {}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export const makePiModels = (adapter: PiModelsAdapter): PiModels["Service"] => {
  const list = Effect.fn("PiModels.list")(function* () {
    const catalog = yield* adapter
      .loadCatalog()
      .pipe(
        Effect.mapError(
          (cause) => new PiModelCatalogError({ operation: "load", message: messageOf(cause) }),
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
          (cause) => new PiModelCatalogError({ operation: "load", message: messageOf(cause) }),
        ),
      );
    return yield* Schema.decodeUnknownEffect(Schema.Array(PiNonChatModel))(catalog).pipe(
      Effect.mapError(
        (cause) => new PiModelCatalogError({ operation: "load", message: cause.message }),
      ),
    );
  });

  const refreshCatalog = Effect.fn("PiModels.refreshCatalog")(() =>
    adapter
      .refreshCatalog()
      .pipe(
        Effect.mapError(
          (cause) => new PiModelCatalogError({ operation: "refresh", message: messageOf(cause) }),
        ),
      ),
  );

  const login = Effect.fn("PiModels.login")(
    (provider: string, authType: "api_key" | "oauth", interaction: PiProviderAuthInteraction) =>
      adapter.login(provider, authType, interaction).pipe(
        Effect.mapError(
          (cause) =>
            new PiProviderAuthError({
              operation: "login",
              provider,
              message: messageOf(cause),
            }),
        ),
      ),
  );

  const logout = Effect.fn("PiModels.logout")((provider: string) =>
    adapter.logout(provider).pipe(
      Effect.mapError(
        (cause) =>
          new PiProviderAuthError({
            operation: "logout",
            provider,
            message: messageOf(cause),
          }),
      ),
    ),
  );

  const resolve = Effect.fn("PiModels.resolve")(function* (selection: ModelSelectionValue) {
    const decoded = yield* Schema.decodeUnknownEffect(ModelSelection)(selection).pipe(
      Effect.mapError(
        () =>
          new UnknownPiModelError({
            provider: selection.provider,
            modelId: selection.modelId,
          }),
      ),
    );
    const models = yield* list();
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
    if (isAntigravityModel(decoded.selection))
      return yield* new PiModelCompletionError({
        message: antigravityDesktopOnly,
        category: "configuration",
      });
    yield* resolve(decoded.selection);
    const completion = adapter.complete(decoded, observeRequest, observeUsage).pipe(
      Effect.mapError((cause) =>
        cause instanceof PiModelCompletionError
          ? cause
          : new PiModelCompletionError({
              message: messageOf(cause),
              category: "completion-failed",
            }),
      ),
    );
    const text = yield* decoded.timeoutMs === undefined
      ? completion
      : completion.pipe(
          Effect.timeout(decoded.timeoutMs),
          Effect.mapError((cause) =>
            cause instanceof PiModelCompletionError
              ? cause
              : new PiModelCompletionError({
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

  return PiModels.of({ list, listNonChat, refreshCatalog, login, logout, resolve, complete });
};

export const makePiModelsLayer = (adapter: PiModelsAdapter) =>
  Layer.succeed(PiModels)(makePiModels(adapter));
