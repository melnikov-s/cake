import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { SettingsCakeChatSection } from "./settings-cake-chat-section";
import { SettingsCakeChatOverlaySection } from "./settings-cake-chat-overlay-section";
import { SettingsMcpSection } from "./settings-mcp-section";
import { SettingsLocalMcpSection } from "./settings-local-mcp-section";
import { SettingsBrowserSection } from "./settings-browser-section";
import { SettingsResourceUseSection } from "./settings-resource-use-section";
import { SettingsWidgetPackagesSection } from "./settings-widget-packages-section";
import { SettingsDictationSection } from "./settings-dictation-section";
import { SettingsSpeechSection } from "./settings-speech-section";
import { SettingsSpeechInputSection } from "./settings-speech-input-section";
import { SettingsScreenCaptureSection } from "./settings-screen-capture-section";
import { SettingsDesktopHostSection } from "./settings-desktop-host-section";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { observer } from "r-state-tree/react";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { Badge } from "./ui/badge";
import { CopyErrorDetailsButton } from "./copy-error-details-button";
import { NavItem } from "./ui/nav-item";
import { Select } from "./ui/select";
import { ChatConfigurationSelector } from "./chat-configuration-selector";
import { ModelPresetSettings } from "./model-preset-settings";
import { RefreshModelsButton } from "./refresh-models-button";
import { SettingsLinesField } from "./settings/settings-lines-field";
import { SettingsPackagesField } from "./settings/settings-packages-field";
import { SettingsExtensionsSection } from "./settings-extensions-section";
import { SettingsTextField } from "./settings/settings-text-field";
import { SearchInput } from "./ui/search-input";
import { SETTINGS_NAV_GROUPS, searchSettings, settingsNavGroups } from "../lib/settings-search";
import { defaultCakePrompts } from "../../contracts/application/cake-prompt-defaults";
import { SettingsPromptField } from "./settings/settings-prompt-field";

const cakePromptDefaults = defaultCakePrompts();

function queueMode(value: string) {
  if (value === "one-at-a-time" || value === "all") return value;
  throw new Error("Unsupported queue mode");
}

function transportMode(value: string) {
  if (value === "sse" || value === "websocket" || value === "websocket-cached" || value === "auto")
    return value;
  throw new Error("Unsupported transport mode");
}

import { SettingsToggle } from "./settings/settings-toggle";
import { SettingsDesktopSharingSection } from "./settings-desktop-sharing-section";
import { SettingsPasskeys } from "./settings-passkeys";
import { SettingsSignedInBrowsers } from "./settings-signed-in-browsers";
import { SettingsAppearanceSection } from "./settings-appearance-section";
import { SettingsHotkeysSection } from "./settings-hotkeys-section";
import { SettingsIntegrationsSection } from "./settings-integrations-section";
import { SettingsProvidersSection } from "./settings-providers-section";
import type { SettingsStore } from "../stores/SettingsStore";
import { LabelSettings } from "./label-settings";
import { SettingsNonChatModelsSection } from "./settings-non-chat-models-section";
import { SettingsKeepAwakeSection } from "./settings-keep-awake-section";
import { SettingsNativeToolsSection } from "./settings-native-tools-section";
import { SettingsAgentNavigationSection } from "./settings-agent-navigation-section";
import { SettingsSignOut } from "./settings-sign-out";
import { SettingsHelper } from "./settings-helper";
import { SettingsHelperContext } from "./settings/settings-change-mark";
import { SettingsSpeechEndSection } from "./settings-speech-end-section";
import { SettingsUtilityModelSection } from "./settings-utility-model-section";
import { SettingsModelChoiceField } from "./settings-model-choice-field";
import { mergeQueueModelHelp } from "../lib/merge-batch-settings";

const SettingsPageContent = observer(function SettingsPageContent({
  settings,
  browserMode = false,
}: {
  settings: SettingsStore;
  browserMode?: boolean;
}) {
  // Static server-supplied presentation capability, never an authorization decision.
  const signInRequired =
    browserMode && document.querySelector('meta[name="cake-sign-in"]') !== null;
  const layer = useRef<HTMLDivElement>(null);
  const configuration = settings.configuration;
  const pi = settings.piSettings;
  const authNotice = settings.authNotice;
  const providers = settings.providers;
  const appearance = settings.appearance;
  const activePage = settings.activePage;
  const hasCustom = providers.catalog.integrations.hasCustom;
  const showIntegrations = providers.catalog.integrations.manageable;
  const navigationGroups = settingsNavGroups(browserMode ? appearance.device : undefined).map(
    (group) => ({
      ...group,
      items: showIntegrations
        ? group.items
        : group.items.filter((item) => item.page !== "integrations"),
    }),
  );
  const pageMetadata = SETTINGS_NAV_GROUPS.flatMap((group) => group.items).find(
    (page) => page.page === activePage,
  );
  if (!pageMetadata) throw new Error(`Settings page is not registered: ${activePage}`);
  const introduction =
    (hasCustom ? pageMetadata.integrationIntroduction : undefined) ?? pageMetadata.introduction;
  const error = settings.errorForPage(activePage);
  const globalError = settings.globalError;
  const failedPages = new Set(settings.sectionErrors.map((failure) => failure.section));
  const piSettingsStatus = providers.loadingSettings
    ? "Loading Pi’s settings…"
    : "Pi’s settings are unavailable.";
  const [searchQuery, setSearchQuery] = useState("");
  const scrollRequest = settings.scrollRequest;
  const hotkeySearchItems = settings.hotkeys.definitions.map((definition) => ({
    page: "hotkeys" as const,
    label: definition.label,
    targetId: `setting-hotkey-${definition.id}`,
    keywords: definition.description,
  }));
  const searchResults = searchSettings(searchQuery, [
    ...hotkeySearchItems,
    ...(appearance.device === undefined
      ? []
      : [
          {
            page: "appearance" as const,
            label: "To-do list layout",
            targetId: "setting-todo-list-layout",
            keywords: "flat group by project todos",
          },
        ]),
  ]);
  const searching = searchQuery.trim().length > 0;
  const searchResultCount = searchResults.reduce((count, group) => count + group.items.length, 0);

  useEffect(() => {
    if (!scrollRequest) return;
    const target = document.getElementById(scrollRequest.targetId);
    if (target) {
      target.setAttribute("data-settings-highlighted", "true");
      target.scrollIntoView?.({ behavior: "smooth", block: "center" });
      return () => target.removeAttribute("data-settings-highlighted");
    }
    document.getElementById("settings-content-scroll")?.scrollTo?.({ top: 0, behavior: "smooth" });
  }, [activePage, scrollRequest]);

  const selectSearchResult = (page: (typeof searchResults)[number]["page"], targetId: string) => {
    settings.requestTarget(page, targetId);
  };
  return (
    <div
      ref={layer}
      data-avatar-bounds
      className="relative grid h-full min-h-0 min-w-0 overflow-clip grid-cols-[252px_minmax(0,1fr)] max-[620px]:grid-cols-1 max-[620px]:grid-rows-[auto_minmax(0,1fr)] phone:grid-cols-1 phone:grid-rows-[auto_minmax(0,1fr)]"
    >
      <div className="hidden items-end gap-2 border-b border-border px-4 py-2 max-[620px]:flex phone:flex">
        <Select
          aria-label="Settings section"
          value={activePage}
          className="min-w-0 flex-1 touch:h-11 touch:text-base"
          onChange={(event) => {
            const page = SETTINGS_NAV_GROUPS.flatMap((group) => group.items).find(
              (item) => item.page === event.target.value,
            );
            if (page) settings.selectPage(page.page);
          }}
        >
          {navigationGroups.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.items.map((item) => (
                <option key={item.page} value={item.page}>
                  {item.label}
                  {failedPages.has(item.page) ? " — Error" : ""}
                </option>
              ))}
            </optgroup>
          ))}
          {/* The compact section menu replaces both sidebar and search. */}
          {!showIntegrations && (!browserMode || activePage === "integrations") && (
            <option value="integrations">
              {activePage === "integrations" ? "Integrations" : "Install integration…"}
            </option>
          )}
        </Select>
        <div data-helper-home className="size-11 shrink-0" />
      </div>
      <aside
        aria-label="Settings sections"
        className="flex min-h-0 flex-col border-r border-border/65 bg-sidebar max-[620px]:hidden phone:hidden"
      >
        <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-5">
          <h1 className="mb-3 px-2.5 text-lg font-bold tracking-tight text-foreground">Settings</h1>
          <SearchInput
            className="mb-5 px-0.5"
            label="Search settings"
            placeholder="Search settings…"
            value={searchQuery}
            onValueChange={setSearchQuery}
          />
          <nav className="grid gap-4" aria-label="Settings pages">
            {searching
              ? searchResults.map((group) => (
                  <div key={group.page}>
                    <p className="mb-1.5 px-2.5 text-xs font-medium text-muted-foreground">
                      {group.label}
                    </p>
                    <div className="grid gap-0.5">
                      {group.items.map((item) => {
                        const active =
                          activePage === item.page && scrollRequest?.targetId === item.targetId;
                        return (
                          <NavItem
                            key={item.targetId}
                            className="px-2.5"
                            label={
                              <span
                                className={cn(
                                  "font-semibold leading-snug",
                                  active
                                    ? "text-sidebar-selection-foreground"
                                    : "text-foreground/90 group-hover/nav-item:text-foreground",
                                )}
                              >
                                {item.label}
                              </span>
                            }
                            badge={
                              failedPages.has(item.page) && (
                                <Badge variant="destructive">Error</Badge>
                              )
                            }
                            active={active}
                            onClick={() => selectSearchResult(item.page, item.targetId)}
                          />
                        );
                      })}
                    </div>
                  </div>
                ))
              : navigationGroups.map((group) => (
                  <div key={group.label}>
                    <p className="mb-1.5 px-2.5 text-xs font-medium text-muted-foreground">
                      {group.label}
                    </p>
                    <div className="grid gap-0.5">
                      {group.items.map((item) => {
                        const active = activePage === item.page;
                        return (
                          <NavItem
                            key={item.page}
                            className="px-2.5"
                            label={
                              <span
                                className={cn(
                                  "font-semibold leading-snug",
                                  active
                                    ? "text-sidebar-selection-foreground"
                                    : "text-foreground/90 group-hover/nav-item:text-foreground",
                                )}
                              >
                                {item.label}
                              </span>
                            }
                            badge={
                              failedPages.has(item.page) && (
                                <Badge variant="destructive">Error</Badge>
                              )
                            }
                            active={active}
                            onClick={() => settings.selectPage(item.page)}
                          />
                        );
                      })}
                    </div>
                  </div>
                ))}
            {searching && searchResultCount === 0 && (
              <p className="px-2.5 text-xs leading-relaxed text-muted-foreground" role="status">
                No settings found for “{searchQuery.trim()}”.
              </p>
            )}
          </nav>
        </div>
        <div className="flex h-12 shrink-0 items-end border-t border-border/65 px-4">
          <div data-helper-home className="size-10" />
        </div>
      </aside>
      <div
        id="settings-content-scroll"
        className="min-h-0 overflow-y-auto [scrollbar-gutter:stable] [&_[data-settings-highlighted]]:rounded-md [&_[data-settings-highlighted]]:outline-2 [&_[data-settings-highlighted]]:outline-offset-4 [&_[data-settings-highlighted]]:outline-ring"
      >
        <div aria-hidden="true" className="h-[var(--settings-helper-cover,0px)]" />
        <div className="mx-auto max-w-4xl px-8 py-8 pb-16 max-[620px]:px-4 max-[620px]:py-4 phone:pb-safe-4">
          <div className="mb-6">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-xl font-semibold text-foreground">{pageMetadata.label}</h2>
              {activePage === "models" && <RefreshModelsButton catalog={providers.catalog} />}
            </div>
            {introduction && <p className="mt-1 text-xs text-muted-foreground">{introduction}</p>}
          </div>
          {globalError && (
            <Callout
              variant="error"
              role="alert"
              aria-label="Settings unavailable"
              className="mb-4"
            >
              <strong>Settings unavailable</strong>
              <span className="text-xs">{globalError.message}</span>
              {globalError.details && (
                <CopyErrorDetailsButton key={globalError.details} details={globalError.details} />
              )}
              <Button
                variant="outline"
                size="sm"
                className="w-fit"
                onClick={() => void providers.loadSettings()}
              >
                Retry loading settings
              </Button>
            </Callout>
          )}
          {error && (
            <Callout
              variant="error"
              role="alert"
              aria-label={`${pageMetadata.label} operation failed`}
              className="mb-4"
            >
              <strong>Operation failed</strong>
              <span className="text-xs">{error.message}</span>
              {error.details && (
                <CopyErrorDetailsButton key={error.details} details={error.details} />
              )}
            </Callout>
          )}
          {authNotice?.kind === "notice" && (
            <Callout
              variant={
                authNotice.tone === "error"
                  ? "error"
                  : authNotice.tone === "warning"
                    ? "warning"
                    : "default"
              }
              className="mb-4"
            >
              <strong>{authNotice.title}</strong>
              <span className="text-xs">{authNotice.detail}</span>
            </Callout>
          )}

          {activePage === "mcp" && (
            <div className="grid gap-6">
              <SettingsLocalMcpSection settings={settings.localMcp} />
              <SettingsMcpSection settings={settings.mcp} />
            </div>
          )}
          {activePage === "widget-packages" && (
            <SettingsWidgetPackagesSection settings={settings.widgetPackages} />
          )}
          {activePage === "browser" && <SettingsBrowserSection preferences={settings.browser} />}
          {activePage === "resources" && (
            <SettingsResourceUseSection store={settings.resourceUse} />
          )}
          {(activePage === "images" || activePage === "classifiers") && (
            <SettingsNonChatModelsSection
              type={activePage === "images" ? "image" : "classifier"}
              preferences={settings.nonChatModels}
              providers={providers}
            />
          )}

          {activePage === "integrations" && (
            <SettingsIntegrationsSection catalog={providers.catalog} browserMode={browserMode} />
          )}
          {activePage === "models" && (
            <div className="grid gap-5">
              {configuration?.session?.model && configuration.canConfigure && (
                <SettingsSection titleId="pi-settings-title" title="Current chat">
                  <SettingsGroup>
                    <SettingsRow
                      label="Model configuration"
                      description={
                        hasCustom && !configuration.canSelectIntegration
                          ? "This session stays with its original integration."
                          : "Model, reasoning effort, and priority mode for this chat."
                      }
                      control="fit"
                    >
                      <ChatConfigurationSelector configuration={configuration} />
                    </SettingsRow>
                  </SettingsGroup>
                </SettingsSection>
              )}

              <ModelPresetSettings settings={settings.modelPresets} />

              <SettingsUtilityModelSection
                titleId="utility-model-title"
                title="Utility model"
                description={
                  hasCustom
                    ? "Uses Pi for background tasks such as naming sessions."
                    : "Runs lightweight background tasks such as naming sessions, and answers questions in Settings."
                }
                placeholder="No utility model"
                store={settings.utilityModel}
                catalog={providers.catalog}
              />
              <SettingsUtilityModelSection
                titleId="memory-recall-model-title"
                title="Memory recall model"
                description="Looks things up in past conversations."
                placeholder="Same as utility model"
                store={settings.memoryRecallModel}
                catalog={providers.catalog}
              />
              <SettingsSpeechEndSection
                store={settings.speechEndModel}
                catalog={providers.catalog}
              />
              <SettingsSection titleId="merge-queue-model-title" title="Merge queue">
                <SettingsGroup>
                  <SettingsModelChoiceField
                    id="setting-merge-queue-model"
                    options={settings.modelChoiceOptions}
                    value={settings.mergeQueueModel.choice}
                    fallback={{ source: "default" }}
                    label="Merge queue model"
                    description={`${mergeQueueModelHelp} A project can choose its own.`}
                    onChange={(choice) => {
                      if (choice?.source !== "inherit")
                        void settings.mergeQueueModel.choose(choice ?? { source: "default" });
                    }}
                  />
                </SettingsGroup>
              </SettingsSection>
            </div>
          )}

          {activePage === "agent" && (
            <div className="grid gap-5">
              <SettingsAgentNavigationSection navigation={settings.agentNavigation} />

              <SettingsSection titleId="behavior-title" title="Agent behavior">
                {pi ? (
                  <SettingsGroup>
                    <SettingsToggle
                      id="setting-auto-compact"
                      label="Auto-compact"
                      description="Compact context automatically when it gets too large."
                      checked={pi.autoCompact}
                      onChange={(value) =>
                        void providers.setPiSetting({ key: "autoCompact", value })
                      }
                    />
                    <SettingsTextField
                      id="setting-compaction-reserve-tokens"
                      label="Compaction reserve"
                      description="Auto-compact when fewer than this many context tokens remain free."
                      value={String(pi.compactionReserveTokens)}
                      onApply={(value) =>
                        void providers.setCompactionTokens("compactionReserveTokens", value)
                      }
                    />
                    <SettingsTextField
                      id="setting-compaction-keep-recent-tokens"
                      label="Compaction keep recent"
                      description="Recent tokens a compaction keeps unsummarized."
                      value={String(pi.compactionKeepRecentTokens)}
                      onApply={(value) =>
                        void providers.setCompactionTokens("compactionKeepRecentTokens", value)
                      }
                    />
                    <SettingsToggle
                      id="setting-automatic-retry"
                      label="Automatic retry"
                      description="Retry transient provider failures automatically."
                      checked={pi.retryEnabled}
                      onChange={(value) =>
                        void providers.setPiSetting({ key: "retryEnabled", value })
                      }
                    />
                    <SettingsToggle
                      id="setting-hide-thinking"
                      label="Hide thinking"
                      description="Hide reasoning blocks in assistant responses."
                      checked={pi.hideThinkingBlock}
                      onChange={(value) =>
                        void providers.setPiSetting({ key: "hideThinkingBlock", value })
                      }
                    />
                    <SettingsRow
                      id="setting-steering-mode"
                      label="Steering mode"
                      description="How steering messages are delivered while Pi is working."
                    >
                      {(field) => (
                        <Select
                          {...field}
                          aria-label="Steering mode"
                          value={pi.steeringMode}
                          onChange={(event) =>
                            void providers.setPiSetting({
                              key: "steeringMode",
                              value: queueMode(event.target.value),
                            })
                          }
                        >
                          <option value="one-at-a-time">One at a time</option>
                          <option value="all">All at once</option>
                        </Select>
                      )}
                    </SettingsRow>
                    <SettingsRow
                      id="setting-follow-up-mode"
                      label="Follow-up mode"
                      description="How queued follow-ups are delivered after Pi stops."
                    >
                      {(field) => (
                        <Select
                          {...field}
                          aria-label="Follow-up mode"
                          value={pi.followUpMode}
                          onChange={(event) =>
                            void providers.setPiSetting({
                              key: "followUpMode",
                              value: queueMode(event.target.value),
                            })
                          }
                        >
                          <option value="one-at-a-time">One at a time</option>
                          <option value="all">All at once</option>
                        </Select>
                      )}
                    </SettingsRow>
                  </SettingsGroup>
                ) : (
                  <p className="text-xs text-muted-foreground">{piSettingsStatus}</p>
                )}
              </SettingsSection>

              <SettingsSection titleId="content-title" title="Content">
                {pi ? (
                  <SettingsGroup>
                    <SettingsToggle
                      id="setting-auto-resize-images"
                      label="Auto-resize images"
                      description="Resize large images for better model compatibility."
                      checked={pi.autoResizeImages}
                      onChange={(value) =>
                        void providers.setPiSetting({ key: "autoResizeImages", value })
                      }
                    />
                    <SettingsToggle
                      id="setting-block-images"
                      label="Block images"
                      description="Prevent images from being sent to model providers."
                      checked={pi.blockImages}
                      onChange={(value) =>
                        void providers.setPiSetting({ key: "blockImages", value })
                      }
                    />
                    <SettingsToggle
                      id="setting-skill-commands"
                      label="Skill commands"
                      description="Register discovered skills as /skill:name commands."
                      checked={pi.enableSkillCommands}
                      onChange={(value) =>
                        void providers.setPiSetting({ key: "enableSkillCommands", value })
                      }
                    />
                    <SettingsToggle
                      id="setting-cache-miss-notices"
                      label="Cache miss notices"
                      description="Show notices for significant prompt-cache misses."
                      checked={pi.showCacheMissNotices}
                      onChange={(value) =>
                        void providers.setPiSetting({ key: "showCacheMissNotices", value })
                      }
                    />
                  </SettingsGroup>
                ) : (
                  <p className="text-xs text-muted-foreground">{piSettingsStatus}</p>
                )}
              </SettingsSection>
            </div>
          )}

          {activePage === "runtime" && (
            <div className="grid gap-5">
              <SettingsKeepAwakeSection settings={settings.keepAwake} />
              <SettingsSection titleId="execution-title" title="Execution">
                {pi ? (
                  <SettingsGroup>
                    <SettingsTextField
                      id="setting-shell-path"
                      label="Shell path"
                      description="Custom shell executable. Leave empty for platform default."
                      value={pi.shellPath}
                      placeholder="/bin/zsh"
                      onApply={(value) => void providers.setPiSetting({ key: "shellPath", value })}
                    />
                    <SettingsTextField
                      id="setting-shell-command-prefix"
                      label="Shell command prefix"
                      description="Command prepended to every Pi shell invocation."
                      value={pi.shellCommandPrefix}
                      placeholder="Optional"
                      onApply={(value) =>
                        void providers.setPiSetting({ key: "shellCommandPrefix", value })
                      }
                    />
                    <SettingsLinesField
                      id="setting-npm-command"
                      label="npm command"
                      description="Command and arguments used for package operations, one per line."
                      value={pi.npmCommand}
                      onApply={(value) => void providers.setPiSetting({ key: "npmCommand", value })}
                    />
                  </SettingsGroup>
                ) : (
                  <p className="text-xs text-muted-foreground">{piSettingsStatus}</p>
                )}
              </SettingsSection>

              <SettingsNativeToolsSection providers={providers} />
              <SettingsExtensionsSection providers={providers} />

              <SettingsSection
                titleId="resources-title"
                title="Resources"
                actions={
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    onClick={() => void providers.reloadPi()}
                  >
                    {pi?.reloadPending ? "Reload queued" : "Reload Pi"}
                  </Button>
                }
              >
                {pi ? (
                  <SettingsGroup>
                    <SettingsPackagesField
                      id="setting-packages"
                      value={pi.packages}
                      onApply={(value) => void providers.setPiSetting({ key: "packages", value })}
                    />
                    <SettingsLinesField
                      id="setting-extension-paths"
                      label="Extension paths"
                      description="One path, glob, inclusion, or exclusion per line."
                      value={pi.extensions}
                      onApply={(value) => void providers.setPiSetting({ key: "extensions", value })}
                    />
                    <SettingsLinesField
                      id="setting-skill-paths"
                      label="Skill paths"
                      description="One path, glob, inclusion, or exclusion per line."
                      value={pi.skills}
                      onApply={(value) => void providers.setPiSetting({ key: "skills", value })}
                    />
                    <SettingsLinesField
                      id="setting-prompt-paths"
                      label="Prompt paths"
                      description="One path, glob, inclusion, or exclusion per line."
                      value={pi.prompts}
                      onApply={(value) => void providers.setPiSetting({ key: "prompts", value })}
                    />
                  </SettingsGroup>
                ) : (
                  <p className="text-xs text-muted-foreground">{piSettingsStatus}</p>
                )}
              </SettingsSection>
            </div>
          )}

          {activePage === "network" && (
            <div className="grid gap-5">
              {settings.desktopConnection && (
                <SettingsDesktopHostSection connection={settings.desktopConnection} />
              )}
              {browserMode ? (
                <>
                  <Callout variant="info">
                    Remote access and passkeys are managed at the Mac that runs Cake.
                  </Callout>
                  {signInRequired && (
                    <>
                      <SettingsSignedInBrowsers
                        store={settings.signedInBrowsers}
                        onHost={false}
                        required
                      />
                      <SettingsSignOut store={settings.signOut} />
                    </>
                  )}
                </>
              ) : !settings.desktopConnection?.remote ? (
                <>
                  <SettingsDesktopSharingSection sharing={settings.desktopSharing} />
                  <SettingsPasskeys
                    sharing={settings.desktopSharing}
                    newSignInsStopped={settings.signedInBrowsers.state?.newSignInsStopped === true}
                  />
                  <SettingsSignedInBrowsers
                    store={settings.signedInBrowsers}
                    onHost
                    required={settings.desktopSharing.state?.preferences.publicOrigin !== undefined}
                  />
                </>
              ) : null}
              <SettingsSection titleId="network-title" title="Network">
                {pi ? (
                  <SettingsGroup>
                    <SettingsRow
                      id="setting-transport"
                      label="Transport"
                      description="Preferred transport when a provider supports more than one."
                    >
                      {(field) => (
                        <Select
                          {...field}
                          aria-label="Provider transport"
                          value={pi.transport}
                          onChange={(event) =>
                            void providers.setPiSetting({
                              key: "transport",
                              value: transportMode(event.target.value),
                            })
                          }
                        >
                          <option value="auto">Automatic</option>
                          <option value="sse">SSE</option>
                          <option value="websocket">WebSocket</option>
                          <option value="websocket-cached">WebSocket cached</option>
                        </Select>
                      )}
                    </SettingsRow>
                    <SettingsRow
                      id="setting-http-idle-timeout"
                      label="HTTP idle timeout"
                      description="Maximum pause while Pi waits for HTTP data."
                    >
                      {(field) => (
                        <Select
                          {...field}
                          aria-label="HTTP idle timeout"
                          value={pi.httpIdleTimeoutMs}
                          onChange={(event) =>
                            void providers.setPiSetting({
                              key: "httpIdleTimeoutMs",
                              value: Number(event.target.value),
                            })
                          }
                        >
                          <option value={30_000}>30 seconds</option>
                          <option value={60_000}>1 minute</option>
                          <option value={120_000}>2 minutes</option>
                          <option value={300_000}>5 minutes</option>
                          <option value={0}>Disabled</option>
                        </Select>
                      )}
                    </SettingsRow>
                  </SettingsGroup>
                ) : (
                  <p className="text-xs text-muted-foreground">{piSettingsStatus}</p>
                )}
              </SettingsSection>

              <SettingsSection titleId="safety-title" title="Safety & privacy">
                {pi ? (
                  <SettingsGroup>
                    <SettingsToggle
                      id="setting-anthropic-extra-usage-warning"
                      label="Anthropic extra usage warning"
                      description="Warn when subscription authentication may use paid extra usage."
                      checked={pi.anthropicExtraUsageWarning}
                      onChange={(value) =>
                        void providers.setPiSetting({ key: "anthropicExtraUsageWarning", value })
                      }
                    />
                  </SettingsGroup>
                ) : (
                  <p className="text-xs text-muted-foreground">{piSettingsStatus}</p>
                )}
              </SettingsSection>
            </div>
          )}

          {activePage === "cake-chat" && (
            <div className="grid gap-5">
              <SettingsCakeChatSection settings={settings} />
              {!browserMode && <SettingsCakeChatOverlaySection store={settings.cakeChatOverlay} />}
            </div>
          )}

          {activePage === "prompts" && (
            <div className="grid gap-5">
              <SettingsGroup>
                <SettingsToggle
                  id="setting-post-process-prompts"
                  label="Post-process prompts on send"
                  description="Use the utility model to correct dictation mistakes in messages and comments before they are sent. It also gets recent messages and project names. The original stays with the message."
                  checked={settings.cakePrompts.postProcessOnSend}
                  disabled={!settings.cakePrompts.prompts || settings.cakePrompts.savingPostProcess}
                  onChange={(enabled) => void settings.cakePrompts.setPostProcessOnSend(enabled)}
                />
                {settings.cakePrompts.postProcessOnSend && settings.cakePrompts.prompts && (
                  <SettingsPromptField
                    id="setting-prompt-message-cleanup"
                    label="Message cleanup"
                    description="What to correct in a message, and what to keep."
                    value={settings.cakePrompts.prompts.messageCleanup ?? ""}
                    defaultValue={cakePromptDefaults.messageCleanup}
                    onApply={(value) => void settings.cakePrompts.update("messageCleanup", value)}
                  />
                )}
              </SettingsGroup>
              <SettingsSection
                titleId="global-instructions-title"
                title="Global custom instructions"
              >
                <SettingsGroup>
                  <SettingsPromptField
                    id="setting-global-custom-instructions"
                    label="Global instructions"
                    description="Used in every chat and session, including subagents and automations."
                    value={settings.globalInstructions.instructions}
                    defaultValue=""
                    onApply={(value) => void settings.globalInstructions.update(value)}
                  />
                </SettingsGroup>
              </SettingsSection>

              <SettingsSection titleId="scoped-instructions-title" title="Scoped instructions">
                <SettingsGroup>
                  <SettingsPromptField
                    id="setting-cake-chat-instructions"
                    label="Permanent-chat instructions"
                    description="Added to the global instructions in Cake Chat, Project Chats and their side chats."
                    value={settings.cakeChat.preferences.instructions}
                    defaultValue=""
                    onApply={(value) => void settings.cakeChat.setInstructions(value)}
                  />
                  <SettingsPromptField
                    id="setting-user-session-instructions"
                    label="User-session instructions"
                    description="Added to the global instructions in sessions you start and their side chats."
                    value={settings.userInstructions.instructions}
                    defaultValue=""
                    onApply={(value) => void settings.userInstructions.update(value)}
                  />
                  <SettingsPromptField
                    id="setting-delegated-session-instructions"
                    label="Delegated-session instructions"
                    description="Added to the global instructions in sessions and subagents that an agent starts. Automations do not use them."
                    value={settings.delegatedInstructions.instructions}
                    defaultValue=""
                    onApply={(value) => void settings.delegatedInstructions.update(value)}
                  />
                </SettingsGroup>
              </SettingsSection>

              {settings.cakePrompts.prompts && (
                <SettingsSection titleId="cake-prompts-title" title="Worktree automation">
                  <SettingsGroup>
                    <SettingsPromptField
                      id="setting-prompt-worktree-commit"
                      label="Commit before merge"
                      description="Sent when a worktree has uncommitted changes before landing."
                      variables="{{target}}"
                      value={settings.cakePrompts.prompts.worktreeCommit ?? ""}
                      defaultValue={cakePromptDefaults.worktreeCommit}
                      onApply={(value) => void settings.cakePrompts.update("worktreeCommit", value)}
                    />
                    <SettingsPromptField
                      id="setting-prompt-worktree-rebase-conflict"
                      label="Rebase conflict"
                      description="Sent when a standalone worktree rebase stops on conflicts."
                      variables="{{target}}, {{files}}"
                      value={settings.cakePrompts.prompts.worktreeRebaseConflict ?? ""}
                      defaultValue={cakePromptDefaults.worktreeRebaseConflict}
                      onApply={(value) =>
                        void settings.cakePrompts.update("worktreeRebaseConflict", value)
                      }
                    />
                    <SettingsPromptField
                      id="setting-prompt-worktree-preserve-conflict"
                      label="Merge conflict"
                      description="Sent when preserving commits requires conflict resolution."
                      variables="{{target}}, {{files}}"
                      value={settings.cakePrompts.prompts.worktreePreserveConflict ?? ""}
                      defaultValue={cakePromptDefaults.worktreePreserveConflict}
                      onApply={(value) =>
                        void settings.cakePrompts.update("worktreePreserveConflict", value)
                      }
                    />
                    <SettingsPromptField
                      id="setting-prompt-worktree-squash-conflict"
                      label="Squash conflict"
                      description="Sent when a squash landing requires conflict resolution."
                      variables="{{target}}, {{files}}"
                      value={settings.cakePrompts.prompts.worktreeSquashConflict ?? ""}
                      defaultValue={cakePromptDefaults.worktreeSquashConflict}
                      onApply={(value) =>
                        void settings.cakePrompts.update("worktreeSquashConflict", value)
                      }
                    />
                    <SettingsPromptField
                      id="setting-prompt-worktree-squash-message"
                      label="Squash commit message"
                      description="Sent when Cake needs the agent to propose the squash commit message."
                      variables="{{target}}"
                      value={settings.cakePrompts.prompts.worktreeSquashMessage ?? ""}
                      defaultValue={cakePromptDefaults.worktreeSquashMessage}
                      onApply={(value) =>
                        void settings.cakePrompts.update("worktreeSquashMessage", value)
                      }
                    />
                  </SettingsGroup>
                </SettingsSection>
              )}
            </div>
          )}

          {activePage === "labels" && (
            <LabelSettings
              store={settings.globalLabels}
              title="Global labels"
              description="Available in every project. Choose them from a session avatar; changes save immediately."
              placeholder="New global label"
            />
          )}

          {activePage === "providers" && (
            <SettingsProvidersSection
              providers={providers}
              providerGroups={providers.catalog.providerAccounts.filter(
                (group) =>
                  !group.integration ||
                  Boolean(providers.catalog.integrations.available(group.integration)),
              )}
            />
          )}
          {activePage === "voice" &&
            (browserMode ? (
              <Callout variant="info">
                Voice and dictation are available only in the Cake desktop app.
              </Callout>
            ) : (
              <div className="grid gap-5">
                <SettingsDictationSection
                  store={settings.dictation}
                  prompts={settings.cakePrompts}
                  cleanup={settings.speechCleanup}
                />
                <SettingsSpeechInputSection
                  store={settings.speechInput}
                  shownTarget={scrollRequest?.targetId}
                />
                <SettingsSpeechSection speech={settings.speech} />
              </div>
            ))}
          {activePage === "appearance" && <SettingsAppearanceSection appearance={appearance} />}
          {activePage === "screen-capture" &&
            (browserMode ? (
              <Callout>Screen capture is available only in the Cake desktop app.</Callout>
            ) : (
              <SettingsScreenCaptureSection capture={settings.screenCapture} />
            ))}
          {activePage === "hotkeys" && <SettingsHotkeysSection hotkeys={settings.hotkeys} />}
        </div>
      </div>
      <SettingsHelper helper={settings.helper} layer={layer} />
    </div>
  );
});

export function SettingsPage(props: ComponentProps<typeof SettingsPageContent>) {
  return (
    <SettingsHelperContext.Provider value={props.settings.helper}>
      <SettingsPageContent {...props} />
    </SettingsHelperContext.Provider>
  );
}
