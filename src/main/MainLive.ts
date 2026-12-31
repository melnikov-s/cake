import { homedir, release } from "node:os";
import { dirname, join } from "node:path";
import { makeLocalSpeechLive } from "../services/speech/LocalSpeechLive";
import { makeSpeechVoicesLive } from "../services/speech/SpeechVoicesLive";
import { IntegrationRegistry } from "../services/integrations/IntegrationRegistry";
import { safeStorage, type App } from "electron";
import { voiceProfileEncryption } from "./voice-profile-encryption";
import { BootstrapLive } from "./BootstrapLive";
import { Effect, Layer, Option } from "effect";
import type { CakePaths } from "../config/CakePaths";
import type { LocalSpeechEngine } from "../contracts/speech/local-speech-data";
import * as keepAwake from "../domain/desktop/keepAwake";
import * as cakeChatLocations from "../domain/cake-chats/cakeChatLocations";
import { makeCakeRpcServerLive } from "../ipc/server/CakeRpcServer";
import { CakeRpc } from "../ipc/protocol/CakeRpc";
import { makeElectronRpcServerProtocolLive } from "../ipc/transport/ElectronRpcServerProtocol";
import { BrowserLive } from "../services/browser/BrowserLive";
import { makeDictationLive } from "../services/dictation/DictationLive";
import { makeElectronLive } from "../services/electron/ElectronLive";
import { makeSleepBlockerLive } from "../services/electron/SleepBlockerLive";
import { DesktopSharing } from "../services/electron/DesktopSharing";
import { SourceUpdates } from "../services/electron/SourceUpdates";
import { makeDesktopHostLive } from "../services/electron/DesktopHostLive";
import { makeDesktopSharingLive } from "../layers/DesktopSharingLive";
import { makeElectronProcesses } from "../services/electron/electron-processes";
import { NativeAttachmentsLive } from "../services/filesystem/NativeAttachmentsLive";
import { makeWindowStateStorageLive } from "../services/storage/WindowStateStorage";
import { VsCodeViewsLive } from "../services/vscode/VsCodeViewsLive";
import { RenderedWidgetCaptureLive } from "../services/widgets/RenderedWidgetCaptureLive";
import { makeSourceUpdatesLive } from "../layers/SourceUpdatesLive";
import { makeSourceBuildsLive } from "../services/source-builds/SourceBuildsLive";
import { previousBuildMayReturn, type SourceLaunch } from "./source-launch";
import { makeBackendLive, type BackendLiveOptions } from "../backend/BackendLive";

export interface MainLiveOptions extends Pick<
  BackendLiveOptions,
  "builtinIntegrations" | "resourceLimits"
> {
  readonly application: App;
  readonly paths: CakePaths;
  readonly userData: string;
  readonly dictationHelperPath: string;
  /** What this computer speaks with. Undefined where local speech is unsupported. */
  readonly speechEngine: LocalSpeechEngine | undefined;
  readonly cakeIconPath: string;
  readonly annotationMenuIconPath: string;
  readonly chatMenuIconPath: string;
  readonly homeDirectory?: string;
  /** The built browser app, if it isn't beside this build. */
  readonly browserAssetsDirectory?: string;
  /** Set when Cake runs from a source checkout and can restart into a newer build of it. */
  readonly sourceLaunch?: SourceLaunch;
}

/** One backend, native host capabilities, and the host-supplied IPC endpoint. */
export const makeMainLive = (options: MainLiveOptions) => {
  const homeDirectory = options.homeDirectory ?? homedir();
  const DictationLive = makeDictationLive(
    join(options.userData, "dictation"),
    process.platform === "darwin" &&
      process.arch === "arm64" &&
      Number.parseInt(release(), 10) >= 23,
    options.dictationHelperPath,
    voiceProfileEncryption(safeStorage),
  );
  // One home directory for backend services and window endpoints alike.
  const backendOptions = {
    paths: options.paths,
    homeDirectory,
    ...(options.resourceLimits ? { resourceLimits: options.resourceLimits } : null),
    hostProcesses: makeElectronProcesses(options.application),
    previousBuildMayReturn,
    ...(options.builtinIntegrations ? { builtinIntegrations: options.builtinIntegrations } : null),
  };
  const cakeChat = cakeChatLocations.configuration(backendOptions);
  const BackendLive = makeBackendLive(backendOptions, (foundation) => {
    const ElectronLive = makeElectronLive({
      application: options.application,
      cakeIconPath: options.cakeIconPath,
      annotationMenuIconPath: options.annotationMenuIconPath,
      chatMenuIconPath: options.chatMenuIconPath,
      preloadPath: join(import.meta.dirname, "../preload/preload.cjs"),
      rendererPath: join(import.meta.dirname, "../renderer/index.html"),
    }).pipe(Layer.provide(foundation));
    const HostFoundationLive = Layer.suspend(() => Layer.merge(foundation, ElectronLive));
    const ViewsLive = VsCodeViewsLive.pipe(Layer.provide(HostFoundationLive));
    return Layer.mergeAll(
      ElectronLive,
      ViewsLive,
      DictationLive,
      makeLocalSpeechLive(
        join(options.userData, "speech-output"),
        options.speechEngine,
        join(dirname(options.dictationHelperPath), "cake-speech"),
      ),
      makeWindowStateStorageLive(options.userData, previousBuildMayReturn).pipe(
        Layer.provide(foundation),
      ),
      Layer.mergeAll(BrowserLive, RenderedWidgetCaptureLive, NativeAttachmentsLive).pipe(
        Layer.provide(HostFoundationLive),
      ),
    );
  });
  const { sourceLaunch } = options;
  const UpdatesLive = sourceLaunch
    ? makeSourceUpdatesLive({
        ...sourceLaunch,
        quit: () => options.application.quit(),
        abandon: (reason) => {
          console.error(`[cake.main] ${reason}`);
          options.application.exit(1);
        },
      }).pipe(
        Layer.provide(makeSourceBuildsLive(sourceLaunch).pipe(Layer.provide(BootstrapLive))),
        Layer.provide(BackendLive),
      )
    : Layer.empty;
  const VoicesLive = Layer.unwrap(
    Effect.map(IntegrationRegistry, (registry) =>
      makeSpeechVoicesLive(join(options.userData, "speech-output"), registry.voiceSources()),
    ),
  ).pipe(Layer.provide(BackendLive));
  // Browsers get the services that sharing is built with.
  const SharingLive = makeDesktopSharingLive(
    { homeDirectory, cakeChat },
    options.browserAssetsDirectory ?? join(import.meta.dirname, "../browser"),
    options.userData,
  ).pipe(Layer.provide(Layer.mergeAll(BackendLive, UpdatesLive, VoicesLive)));
  const SettledUpdateLive = Layer.effectDiscard(
    Effect.gen(function* () {
      const updates = yield* Effect.serviceOption(SourceUpdates);
      if (Option.isSome(updates))
        yield* updates.value.settle(yield* DesktopSharing).pipe(Effect.forkScoped);
      else
        yield* (yield* DesktopSharing).resume().pipe(
          Effect.catch((error) => Effect.logError("Could not restore browser sharing", error)),
          Effect.forkScoped,
        );
    }),
  ).pipe(Layer.provide(Layer.merge(SharingLive, UpdatesLive)));
  const HostLive = Layer.suspend(() =>
    Layer.mergeAll(
      BackendLive,
      VoicesLive,
      SharingLive,
      UpdatesLive,
      makeDesktopHostLive(options.application, options.userData, { kind: "local" }),
    ),
  );
  const SleepPreventionLive = Layer.effectDiscard(keepAwake.run().pipe(Effect.forkScoped)).pipe(
    Layer.provide(makeSleepBlockerLive(options.application)),
    Layer.provide(BackendLive),
  );
  const ProtocolLive = makeElectronRpcServerProtocolLive(CakeRpc).pipe(Layer.provide(BackendLive));
  const RpcLive = makeCakeRpcServerLive(homeDirectory, cakeChat).pipe(
    Layer.provide(ProtocolLive),
    Layer.provide(HostLive),
  );
  return Layer.mergeAll(HostLive, RpcLive, SleepPreventionLive, SettledUpdateLive);
};
