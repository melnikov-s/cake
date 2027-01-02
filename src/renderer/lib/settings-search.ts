import { resourceAlertsText } from "../../contracts/application/resource-use";
import { keepAwakeText } from "../../contracts/application/keep-awake";
import type { SettingsPageId } from "../../contracts/application/settings-navigation";

export type SettingsSearchItem = {
  page: SettingsPageId;
  label: string;
  targetId: string;
  keywords?: string;
};

type SettingsNavItem = {
  page: SettingsPageId;
  label: string;
  /** Extra search terms for every setting on the page. */
  keywords?: string;
  /** Only for a fact the page itself does not show. */
  introduction?: string;
  integrationIntroduction?: string;
  settings: readonly Omit<SettingsSearchItem, "page">[];
};

const sharedWithTerminal = "Pi in the terminal uses these settings too.";

export const SETTINGS_NAV_GROUPS: ReadonlyArray<{
  label: string;
  items: readonly SettingsNavItem[];
}> = [
  {
    label: "Intelligence",
    items: [
      {
        page: "models",
        label: "Models",
        keywords: "Model presets and utility",
        introduction:
          "Your default preset sets the model and reasoning for new Cake chats and sessions.",
        integrationIntroduction:
          "New sessions use your default preset. Permanent chats use the first eligible preset if the default is for sessions only.",
        settings: [
          { label: "Current chat model configuration", targetId: "pi-settings-title" },
          { label: "Model presets", targetId: "model-presets-title", keywords: "fast mode" },
          { label: "Utility model", targetId: "utility-model-title", keywords: "background tasks" },
          {
            label: "Memory recall model",
            targetId: "memory-recall-model-title",
            keywords: "look up past conversations history search",
          },
          {
            label: "End-of-speech model",
            targetId: "speech-end-model-title",
            keywords: "voice mode finished talking pause detector classifier turn",
          },
          {
            label: "Merge queue model",
            targetId: "setting-merge-queue-model",
            keywords: "failed check repair batch agent",
          },
        ],
      },
      {
        page: "integrations",
        label: "Integrations",
        keywords: "Turn on, install and remove",
        introduction:
          "Choose an integration when you start a session. Existing sessions keep their original integration.",
        settings: [
          {
            label: "Installed integrations",
            targetId: "installed-integrations",
            keywords:
              "add remove install plugin TypeScript built-in enable disable turn on off icon image",
          },
        ],
      },
      {
        page: "images",
        label: "Images",
        keywords: "Generation preferences",
        settings: [
          {
            label: "Preferred image model",
            targetId: "setting-image-preference",
            keywords: "OpenRouter generation credentials codemode",
          },
        ],
      },
      {
        page: "classifiers",
        label: "Classifiers",
        keywords: "Typed model preferences",
        settings: [
          {
            label: "Preferred classifier model",
            targetId: "setting-classifier-preference",
            keywords: "TypeSafe Jev classification credentials codemode",
          },
        ],
      },
      {
        page: "providers",
        label: "Providers",
        introduction: sharedWithTerminal,
        keywords: "Accounts and API keys",
        integrationIntroduction: "Manage provider accounts and API keys for each integration.",
        settings: [
          {
            label: "Provider accounts and API keys",
            targetId: "providers-title",
            keywords: "authentication login oauth token connect disconnect",
          },
        ],
      },
      {
        page: "agent",
        label: "Agent",
        introduction: sharedWithTerminal,
        keywords: "Behavior and content",
        settings: [
          {
            label: "Allow agent session navigation",
            targetId: "setting-agent-session-navigation",
            keywords: "permission open conversation pane window disable",
          },
          { label: "Auto-compact", targetId: "setting-auto-compact", keywords: "context" },
          {
            label: "Compaction reserve",
            targetId: "setting-compaction-reserve-tokens",
            keywords: "auto-compact context tokens threshold",
          },
          {
            label: "Compaction keep recent",
            targetId: "setting-compaction-keep-recent-tokens",
            keywords: "auto-compact context tokens summary",
          },
          { label: "Automatic retry", targetId: "setting-automatic-retry", keywords: "failures" },
          {
            label: "Hide thinking",
            targetId: "setting-hide-thinking",
            keywords: "reasoning blocks",
          },
          {
            label: "Steering mode",
            targetId: "setting-steering-mode",
            keywords: "messages delivery",
          },
          {
            label: "Follow-up mode",
            targetId: "setting-follow-up-mode",
            keywords: "queued messages",
          },
          { label: "Auto-resize images", targetId: "setting-auto-resize-images" },
          { label: "Block images", targetId: "setting-block-images" },
          { label: "Skill commands", targetId: "setting-skill-commands" },
          { label: "Cache miss notices", targetId: "setting-cache-miss-notices" },
        ],
      },
    ],
  },
  {
    label: "Pi runtime",
    items: [
      {
        page: "mcp",
        label: "MCP servers",
        settings: [
          {
            label: "Cake MCP server",
            targetId: "local-mcp-settings-title",
            keywords: "external assistant access HTTP port token full control",
          },
          {
            label: "MCP configuration",
            targetId: "mcp-settings-title",
            keywords: "servers stdio http executable env oauth tool exposure backend project",
          },
        ],
      },
      {
        page: "runtime",
        label: "Execution & resources",
        introduction: "Pi in the terminal uses these settings too, except Sleep.",
        settings: [
          {
            label: keepAwakeText.label,
            targetId: "setting-keep-awake",
            keywords: "sleep caffeinate power battery lid idle display",
          },
          { label: "Codemode", targetId: "setting-codemode", keywords: "image classifier scripts" },
          { label: "Tool search", targetId: "setting-tool-search" },
          {
            label: "Default tools",
            targetId: "setting-default-tools",
            keywords: "activation plus minus",
          },
          { label: "Codemode inline budget", targetId: "setting-codemode-inline-budget" },
          { label: "Shell path", targetId: "setting-shell-path" },
          { label: "Shell command prefix", targetId: "setting-shell-command-prefix" },
          { label: "npm command", targetId: "setting-npm-command", keywords: "package operations" },
          { label: "Packages", targetId: "setting-packages", keywords: "json sources" },
          { label: "Extension paths", targetId: "setting-extension-paths" },
          { label: "Skill paths", targetId: "setting-skill-paths" },
          { label: "Prompt paths", targetId: "setting-prompt-paths" },
        ],
      },
      {
        page: "network",
        label: "Network & privacy",
        settings: [
          {
            label: "Remote access",
            targetId: "setting-browser-sharing",
            keywords:
              "browser sharing server http desktop enable port network internet address google oauth allowed accounts tailscale funnel qr code signed in browsers devices sign out history",
          },
          {
            label: "Passkeys",
            targetId: "setting-passkeys",
            keywords: "add a device phone iphone face id touch id sign in qr code browser sharing",
          },
          { label: "Transport", targetId: "setting-transport", keywords: "websocket sse" },
          { label: "HTTP idle timeout", targetId: "setting-http-idle-timeout" },
          {
            label: "Anthropic extra usage warning",
            targetId: "setting-anthropic-extra-usage-warning",
          },
        ],
      },
    ],
  },
  {
    label: "Application",
    items: [
      {
        page: "widget-packages",
        label: "Widget packages",
        keywords: "Shared browser dependencies",
        introduction:
          "Interactive widgets can load these npm packages. Install only packages you trust.",
        settings: [
          {
            label: "Widget packages",
            targetId: "widget-packages-title",
            keywords: "npm install remove registry dependency browser artifact",
          },
        ],
      },
      {
        page: "cake-chat",
        label: "Cake Chat",
        keywords: "Persistent assistant and memory",
        settings: [
          {
            label: "Drop-down Cake Chat",
            targetId: "cake-chat-overlay-settings-title",
            keywords: "global shortcut hotkey quake overlay command backquote",
          },
          {
            label: "Bring selected text along",
            targetId: "setting-cake-chat-overlay-selected-text",
            keywords: "accessibility selection highlighted clipboard copy drop-down",
          },
        ],
      },
      {
        page: "browser",
        label: "Browser",
        keywords: "Home page",
        settings: [
          {
            label: "Home page",
            targetId: "setting-browser-home",
            keywords: "browser default start url address favorites google",
          },
        ],
      },
      {
        page: "voice",
        label: "Voice & Dictation",
        keywords: "Speech input, cleanup, and output",
        settings: [
          {
            label: "Dictation mode and microphone",
            targetId: "dictation-title",
            keywords: "voice microphone speech Parakeet download model recognition local",
          },
          {
            label: "Allowed voices",
            targetId: "setting-dictation-voices",
            keywords:
              "dictation voice mode speech only my voice selected voices everyone background noise overlap speaker filter enroll record add voice sample rename delete",
          },
          {
            label: "Submit message by voice",
            targetId: "setting-dictation-voice-submit",
            keywords: "dictation send submit phrase command hands-free",
          },
          {
            label: "Discard standalone utterances",
            targetId: "setting-dictation-discard-filters",
            keywords: "dictation discard filters words phrases match case standalone utterances",
          },
          {
            label: "Prevent automatic refocusing while dictating",
            targetId: "setting-dictation-refocus",
            keywords: "dictation focus refocus autofocus input automatic typing",
          },
          {
            label: "Custom vocabulary",
            targetId: "setting-dictation-vocabulary",
            keywords:
              "known words aliases company names spelling phrases local raw acoustic boosting CTC encoder",
          },
          {
            label: "Text processing",
            targetId: "setting-text-processing",
            keywords:
              "recognition streaming revisions punctuation capitalization utility cleanup fillers",
          },
          {
            label: "Minimum characters for speech cleanup",
            targetId: "setting-cleanup-minimum-characters",
            keywords:
              "dictation voice speech utility cleanup threshold length short transcripts bypass Unicode",
          },
          {
            label: "Utility cleanup prompt",
            targetId: "setting-prompt-dictation-cleanup",
            keywords: "dictation voice speech instructions summarize rambling post processing",
          },
          {
            label: "Speaking voice",
            targetId: "speech-output-title",
            keywords:
              "conversation hands-free speech audio microphone Phonon Everly British American character listen preview Pocket TTS integration local offline download remove model speed",
          },
          {
            label: "Speech detection sensitivity",
            targetId: "voice-speechStartThreshold",
            keywords: "voice threshold background noise detection microphone quiet speech",
          },
          {
            label: "Advanced speech input",
            targetId: "advanced-voice-title",
            keywords:
              "countdown automatic send pause duration interruption barge-in lookback continuation",
          },
          {
            label: "Let speech interrupt answers",
            targetId: "setting-voice-interruptions",
            keywords:
              "voice mode interruption barge-in background noise stop talking over take turns keep words",
          },
        ],
      },
      {
        page: "screen-capture",
        label: "Screen Capture",
        keywords: "Screenshot attachments",
        settings: [
          {
            label: "Talk & Draw shortcut",
            targetId: "setting-talk-and-draw-shortcut",
            keywords: "screenshot global recording speech freehand microphone",
          },
          {
            label: "Open Talk & Draw on another display",
            targetId: "setting-auto-place-talk-and-draw",
            keywords: "screenshot Sidecar iPad Apple Pencil external monitor automatic placement",
          },
          {
            label: "Capture shortcut and image size",
            targetId: "screen-capture-title",
            keywords:
              "screenshot crop rectangle arrow annotation global shortcut image attachment resize",
          },
        ],
      },
      {
        page: "prompts",
        label: "Instructions & prompts",
        keywords: "Personal agent guidance and automatic workflow messages",
        settings: [
          {
            label: "Post-process prompts on send",
            targetId: "setting-post-process-prompts",
            keywords:
              "composer utility model message cleanup prompt typed dictated mistakes comments original before delivery",
          },
          {
            label: "Global custom instructions",
            targetId: "setting-global-custom-instructions",
            keywords: "personal system prompt agent universal everywhere",
          },
          {
            label: "Permanent-chat instructions",
            targetId: "setting-cake-chat-instructions",
            keywords: "shared permanent global Cake Chat project guidance",
          },
          {
            label: "User-session instructions",
            targetId: "setting-user-session-instructions",
            keywords: "MySession My sessions human personal guidance",
          },
          {
            label: "Delegated-session instructions",
            targetId: "setting-delegated-session-instructions",
            keywords: "agent subagent context fork guidance",
          },
          { label: "Commit before merge", targetId: "setting-prompt-worktree-commit" },
          { label: "Rebase conflict", targetId: "setting-prompt-worktree-rebase-conflict" },
          { label: "Merge conflict", targetId: "setting-prompt-worktree-preserve-conflict" },
          { label: "Squash conflict", targetId: "setting-prompt-worktree-squash-conflict" },
          { label: "Squash commit message", targetId: "setting-prompt-worktree-squash-message" },
        ],
      },
      {
        page: "labels",
        label: "Session labels",
        keywords: "Global workflow labels",
        settings: [
          {
            label: "Global session labels",
            targetId: "session-labels-title",
            keywords: "workflow labels colors projects",
          },
        ],
      },
      {
        page: "appearance",
        label: "Appearance",
        settings: [
          { label: "Theme", targetId: "setting-theme", keywords: "light dark system color" },
          {
            label: "Dynamic Theme",
            targetId: "setting-dynamic-theme",
            keywords: "dark start end schedule time night",
          },
          {
            label: "Blinders Mode",
            targetId: "setting-blinders-mode",
            keywords: "dim bright images chat dark",
          },
          {
            label: "Left toolbar",
            targetId: "setting-left-toolbar",
            keywords: "rail auto-hide full slim dynamic layout recents recent conversations",
          },
          {
            label: "Work log view",
            targetId: "setting-work-log-view",
            keywords: "auto diff changes tools display conversation options",
          },
          {
            label: "Work log detail",
            targetId: "setting-work-log-detail",
            keywords: "collapsed compact full expanded expansion display conversation options",
          },
          {
            label: "Show session characters",
            targetId: "setting-sidebar-characters",
            keywords: "avatars icons labels squares appearance",
          },
        ],
      },
      {
        page: "hotkeys",
        label: "Hotkeys",
        keywords: "Keyboard shortcuts",
        settings: [
          {
            label: "Keyboard shortcuts",
            targetId: "hotkeys-title",
            keywords: "keys bindings commands",
          },
        ],
      },
      {
        page: "resources",
        label: "Resource use",
        settings: [
          {
            label: resourceAlertsText.label,
            targetId: "setting-resource-alerts",
            keywords: "alerts notifications warning limit guard rails",
          },
          {
            label: "Memory",
            targetId: "memory-use-title",
            keywords: "RAM footprint leak widgets diagnostics",
          },
          {
            label: "CPU",
            targetId: "cpu-use-title",
            keywords: "processor busy loop battery fan widgets diagnostics",
          },
          {
            label: "Disk writes",
            targetId: "disk-writes-title",
            keywords: "SSD wear bytes written files diagnostics",
          },
          {
            label: "Network",
            targetId: "network-use-title",
            keywords: "traffic data bytes sent received connections internet diagnostics",
          },
          {
            label: "Helper processes",
            targetId: "helper-processes-title",
            keywords: "abandoned leftover orphan background dictation speech VS Code diagnostics",
          },
          {
            label: "Freezes",
            targetId: "freezes-title",
            keywords: "hang stuck blocked unresponsive beachball slow window diagnostics",
          },
          {
            label: "Recorded problems",
            targetId: "resource-incidents-title",
            keywords: "incidents investigate leak alert history",
          },
        ],
      },
    ],
  },
];

/** On another device, what belongs to it comes apart from what belongs to Cake. */
export function settingsNavGroups(device: string | undefined): typeof SETTINGS_NAV_GROUPS {
  if (device === undefined) return SETTINGS_NAV_GROUPS;
  const items = SETTINGS_NAV_GROUPS.flatMap((group) => group.items);
  return [
    { label: device, items: items.filter(({ page }) => page === "appearance") },
    { label: "Cake", items: items.filter(({ page }) => page !== "appearance") },
  ];
}

const searchTerms = (value: string) =>
  value
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

export function searchSettings(query: string, additionalItems: readonly SettingsSearchItem[] = []) {
  const terms = searchTerms(query);
  if (terms.length === 0) return [];

  const pages = SETTINGS_NAV_GROUPS.flatMap((group) => group.items);
  return pages.flatMap((page) => {
    const items = [
      ...page.settings.map((setting) => ({ ...setting, page: page.page })),
      ...additionalItems.filter((setting) => setting.page === page.page),
    ].filter((setting) => {
      const searchable = searchTerms(
        `${page.label} ${page.keywords ?? ""} ${setting.label} ${setting.keywords ?? ""}`,
      );
      return terms.every((term) => searchable.some((word) => word.includes(term)));
    });
    return items.length > 0 ? [{ page: page.page, label: page.label, items }] : [];
  });
}
