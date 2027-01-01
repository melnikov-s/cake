import { Schema } from "effect";
import { jsonValueSchema, type JsonValue } from "../../contracts/serialization/json-contract";
import type { AgentSettingsInvocation } from "../../contracts/application/agent-settings-schema";
import { normalizeServerUrl } from "../../contracts/desktop/desktop-host-data";
import { ownerMustConfirm } from "../../contracts/desktop/sign-in-protection";
import type { AgentControlSource } from "./app-control-data";
import type { Client } from "../client/Client";
import type { SettingsStore } from "../stores/SettingsStore";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";
import { submitNativeMcpAction } from "../lib/native-mcp-action";
import { summarizeIntegrationPlugins } from "../../contracts/integrations/plugins";
import { settingsDestinations } from "../../contracts/application/settings-navigation";

export interface AgentSettingsControlHost {
  client: Client;
  settings: SettingsStore;
  signal: AbortSignal;
  showSettings(): void;
  workingDirectory(sessionId: string): string | undefined;
  projectSession(sessionId: string): ProjectSessionStore | undefined;
}

/** Stateless adapter: the same Promise Client/domain boundaries used by manual Settings.
 * Native/window controls deliberately target this originating renderer's existing Stores.
 */
export async function invokeAgentSettings(
  host: AgentSettingsControlHost,
  invocation: AgentSettingsInvocation,
  source?: AgentControlSource,
): Promise<JsonValue> {
  const value = await executeAgentSettings(host, invocation, source);
  // Service projections may include undefined optional properties. Only JSON data
  // leaves this application-control adapter; secrets stay masked by their authority.
  return Schema.decodeUnknownPromise(jsonValueSchema)(JSON.parse(JSON.stringify(value)));
}

async function executeAgentSettings(
  host: AgentSettingsControlHost,
  invocation: AgentSettingsInvocation,
  source?: AgentControlSource,
) {
  const { client, settings, signal } = host;
  signal.throwIfAborted();
  const options = { signal };
  const desktop = () => {
    const connection = settings.desktopConnection;
    if (!connection)
      throw new Error(
        "Native settings are available only in the originating Cake desktop, not a browser.",
      );
    return connection;
  };
  const dictation = () => {
    desktop();
    return settings.dictation;
  };
  const speechView = () => {
    if (!settings.speech.settings) throw new Error("Speech settings are still loading. Try again.");
    return { ...settings.speech.settings, enabled: settings.speech.enabled };
  };
  const dictationView = () => {
    const store = dictation();
    return {
      state: store.state ?? null,
      enabled: store.enabled,
      phase: store.phase,
      deviceId: store.deviceId,
      devices: store.devices,
      busy: store.busy,
      installing: store.installing,
      textProcessingMode: store.textProcessingMode,
      speechInput: settings.speechInput.values,
      error: store.error ?? null,
    };
  };
  switch (invocation.name) {
    case "settings.open": {
      if (!settings.agentNavigation.enabled)
        throw new Error(
          "Agent navigation is disabled in Settings → Agent for this window. The user must enable it manually.",
        );
      const input = invocation.arguments;
      if ("setting" in input) {
        const destination = settingsDestinations[input.setting];
        if (destination.page === "voice") desktop();
        settings.requestTarget(destination.page, destination.targetId);
      } else settings.selectPage(input.page);
      host.showSettings();
      return {
        page: settings.activePage,
        setting: "setting" in input ? input.setting : null,
        navigation: "requested",
      };
    }
    case "settings.integrations.list":
      return summarizeIntegrationPlugins(await client.integrationPlugins.list({}, options));
    case "settings.integrations.install":
      return summarizeIntegrationPlugins(
        await client.integrationPlugins.install(invocation.arguments, options),
      );
    case "settings.integrations.update":
      return summarizeIntegrationPlugins(
        await client.integrationPlugins.update(invocation.arguments, options),
      );
    case "settings.integrations.remove":
      return summarizeIntegrationPlugins(
        await client.integrationPlugins.remove(invocation.arguments, options),
      );
    case "settings.integrations.set-enabled":
      return summarizeIntegrationPlugins(
        await client.integrationPlugins.setEnabled(invocation.arguments, options),
      );
    case "settings.integrations.set-icon":
      return summarizeIntegrationPlugins(
        await client.integrationPlugins.setIcon(invocation.arguments, options),
      );
    case "settings.providers.login": {
      await client.models.login(invocation.arguments, options);
      return { provider: invocation.arguments.provider, authorized: true };
    }
    case "settings.mcp.native": {
      const { name, action, sessionId } = invocation.arguments;
      const targetId =
        sessionId ?? (source?.kind === "project-session" ? source.sessionId : undefined);
      const session = targetId ? host.projectSession(targetId) : undefined;
      if (!session)
        throw new Error("Choose an existing idle Project Session for the native MCP action.");
      await client.mcpSettings.get(
        { projectPath: session.workspacePath, revealSecrets: false },
        options,
      );
      const turnId = await submitNativeMcpAction(client, session, name, action, signal);
      return {
        submitted: true,
        sessionId: session.sessionId,
        turnId,
        authorization: "interactive-not-confirmed",
      };
    }
    case "settings.desktop.get": {
      const connection = desktop();
      return {
        host: await client.desktopHost.current(options),
        autoPlaceTalkAndDraw: settings.screenCapture.autoPlaceTalkAndDraw,
        connected: connection.connected,
        connecting: connection.connecting,
        error: connection.error ?? null,
        sharing: connection.remote ? null : (settings.desktopSharing.state ?? null),
        passkeys: connection.remote ? null : (settings.desktopSharing.passkeys.state ?? null),
      };
    }
    case "settings.desktop.screen-capture": {
      desktop();
      const capture = settings.screenCapture;
      await capture.setAutoPlaceTalkAndDraw(invocation.arguments.autoPlaceTalkAndDraw);
      if (capture.error) throw new Error(capture.error);
      return { autoPlaceTalkAndDraw: capture.autoPlaceTalkAndDraw };
    }
    case "settings.desktop.sharing": {
      if (desktop().remote)
        throw new Error(
          "Desktop sharing is managed in local-host Settings, not remote-host Settings.",
        );
      const sharing = settings.desktopSharing;
      if (sharing.pending)
        throw new Error("Desktop sharing is not ready or is already changing; retry when settled.");
      const { enabled, ...preferences } = invocation.arguments;
      if (enabled && sharing.risks(preferences).length > 0) throw new Error(ownerMustConfirm);
      if (
        enabled &&
        sharing.enabled &&
        (invocation.arguments.bind !== sharing.bind ||
          invocation.arguments.port !== Number(sharing.port) ||
          (invocation.arguments.publicOrigin ?? "") !== sharing.publicOrigin)
      )
        throw new Error(
          "Disable desktop sharing before changing its bind address, port or HTTPS origin, as in manual Settings.",
        );
      const value = await sharing.configure(enabled, enabled ? preferences : undefined);
      if (sharing.error) throw new Error(sharing.error);
      if (!value) throw new Error("Desktop sharing is already changing; retry when settled.");
      return value;
    }
    case "settings.desktop.reconnect": {
      const connection = desktop();
      await connection.retry();
      if (connection.error) throw new Error(connection.error);
      return { connected: connection.connected };
    }
    case "settings.desktop.select-host": {
      const connection = desktop();
      if (connection.selecting) throw new Error("Host selection is already in progress.");
      const input = invocation.arguments;
      if (input.kind === "remote") {
        connection.setUrl(normalizeServerUrl(input.url));
        await connection.selectRemote();
      } else await connection.selectLocal();
      if (connection.error) throw new Error(connection.error);
      return { selectionRequested: true, receiptMayBeLost: true };
    }
    case "settings.speech.get":
      desktop();
      return speechView();
    case "settings.speech.update": {
      desktop();
      const store = settings.speech;
      const input = invocation.arguments;
      speechView();
      if (input.action !== "enable" && input.action !== "cancel-install") {
        if (store.busy || store.installing)
          throw new Error("Speech settings are busy; wait or cancel the install.");
        store.error = undefined;
      }
      switch (input.action) {
        case "enable":
          store.setEnabled(input.enabled);
          return speechView();
        case "speed":
          store.speedDraft = input.speed;
          await store.saveSpeed();
          break;
        case "voice":
          await store.selectVoice(input.voice);
          break;
        case "install":
          await store.downloadVoice();
          break;
        case "cancel-install":
          store.cancelDownload();
          return speechView();
        case "remove":
          await store.removeLocalModel();
          break;
        case "remove-old-downloads":
          await store.removeOldDownloads();
          break;
        case "remove-voice":
          await store.removeVoice(input.voice);
          break;
      }
      if (store.error) throw new Error(store.error);
      return speechView();
    }
    case "settings.dictation.vocabulary.list":
      dictation();
      return client.dictation.listVocabulary(invocation.arguments, options);
    case "settings.dictation.vocabulary.change":
      dictation();
      return client.dictation.changeVocabulary(invocation.arguments, options);
    case "settings.dictation.get": {
      const library = dictation().voices;
      if (!(await library.refresh()))
        throw new Error(library.error ?? "Cannot load allowed voices.");
      signal.throwIfAborted();
      return { ...dictationView(), enrolledVoiceIds: library.selectableIds };
    }
    case "settings.dictation.update": {
      const store = dictation();
      const input = invocation.arguments;
      // These window preferences remain editable in UI during native installation/error.
      switch (input.action) {
        case "voices": {
          const library = store.voices;
          if (!(await library.ensureLoaded()))
            throw new Error(library.error ?? "Cannot load allowed voices.");
          signal.throwIfAborted();
          if (input.voiceIds?.some((id) => !library.selectableIds.includes(id)))
            throw new Error("Choose enrolled voice IDs from settings.dictation.get.");
          if (!(await library.select(input.voiceIds, signal)))
            throw new Error(library.error ?? "Cannot save allowed voices while editing.");
          return dictationView();
        }
        case "voice-submit":
          if (input.phrase !== undefined) settings.speechInput.setDictationSendPhrase(input.phrase);
          settings.speechInput.setDictationVoiceSend(input.enabled);
          return dictationView();
        case "speech-input-number":
          settings.speechInput.setNumber(input.key, input.value);
          return dictationView();
        case "interruptions":
          settings.speechInput.setInterruptions(input.enabled);
          return dictationView();
        case "short-commands":
          settings.speechInput.setShortCommands(input.enabled);
          return dictationView();
        case "discard-filter-add":
          settings.speechInput.addDiscardFilter(input.filter);
          return dictationView();
        case "discard-filter-edit":
          settings.speechInput.editDiscardFilter(input.index, input.filter);
          return dictationView();
        case "discard-filter-remove":
          settings.speechInput.removeDiscardFilter(input.index);
          return dictationView();
        case "reset-speech-input":
          settings.speechInput.reset();
          return dictationView();
        case "processing":
          store.setTextProcessingMode(input.mode);
          return dictationView();
      }
      if (store.busy && input.action !== "cancel-install" && input.action !== "refresh-microphones")
        throw new Error("Dictation installation is busy; wait or cancel the install.");
      if (
        input.action === "enable" &&
        input.enabled &&
        (!store.state?.supported ||
          !store.state.engineAvailable ||
          !store.state.modelPath ||
          store.state.status === "installing")
      )
        throw new Error(
          "Dictation requires a supported desktop, installed speech engine and model, as in manual Settings.",
        );
      store.error = undefined;
      switch (input.action) {
        case "enable":
          await store.setEnabled(input.enabled);
          break;
        case "microphone": {
          if (input.deviceId && !store.devices.some((device) => device.id === input.deviceId))
            throw new Error(
              "Refresh microphones and choose a listed device, or an empty deviceId for the system default.",
            );
          store.setDevice(input.deviceId);
          break;
        }
        case "refresh-microphones":
          await store.refreshDevices();
          break;
        case "install-vocabulary":
          await store.install(true);
          break;
        case "install":
          await store.install();
          break;
        case "cancel-install":
          store.cancelInstall();
          break;
        case "remove":
          await store.remove();
          break;
        case "model-path":
          await store.useModelPath(input.path);
          break;
      }
      if (store.error) throw new Error(store.error);
      return dictationView();
    }
    default:
      throw new Error(`${invocation.name} is owned by the backend`);
  }
}
