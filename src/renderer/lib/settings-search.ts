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
  description?: string;
  introduction?: string;
  integrationIntroduction?: string;
  settings: readonly Omit<SettingsSearchItem, "page">[];
};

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
        description: "Model presets and utility",
        introduction:
          "Your default preset sets the model and reasoning for new Cake chats and sessions.",
        integrationIntroduction:
          "New sessions use your default preset. Permanent chats use the first eligible preset if the default is for sessions only.",
        settings: [
          { label: "Current chat model configuration", targetId: "pi-settings-title" },
          { label: "Model presets", targetId: "model-presets-title", keywords: "fast mode" },
          { label: "Utility model", targetId: "utility-model-title", keywords: "background tasks" },
        ],
      },
      {
        page: "integrations",
        label: "Integrations",
        description: "Turn on, install and remove",
        introduction:
          "Choose an integration when you start a session. Existing sessions keep their original integration.",
        settings: [
          {
            label: "Installed integrations",
            targetId: "installed-integrations",
            keywords: "add remove install plugin TypeScript built-in enable disable turn on off",
          },
        ],
      },
      {
        page: "images",
        label: "Images",
        description: "Generation preferences",
        introduction: "Choose a preferred image-generation model for eligible Project Sessions.",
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
        description: "Typed model preferences",
        introduction: "Choose a preferred classifier model for eligible Project Sessions.",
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
        description: "Accounts and API keys",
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
        description: "Behavior and content",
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
        settings: [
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
        introduction: "Host connection, remote access, provider transport, and privacy.",
        settings: [
          {
            label: "Remote access",
            targetId: "setting-browser-sharing",
            keywords:
              "browser sharing server http desktop enable port network google oauth allowed accounts tailscale funnel qr code",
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
        description: "Shared browser dependencies",
        introduction:
          "Manage trusted npm dependencies used by interactive widgets on the connected backend.",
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
        description: "Persistent assistant and memory",
        settings: [
          {
            label: "History-view budget",
            targetId: "cake-chat-settings-title",
            keywords: "memory context tokens cost",
          },
          {
            label: "Summarization model",
            targetId: "cake-chat-settings-title",
            keywords: "utility background",
          },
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
        page: "voice",
        label: "Voice & Dictation",
        description: "Speech input, cleanup, and output",
        introduction:
          "Shared speech recognition, text processing, and voice output for dictation and conversation mode.",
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
              "dictation speech only my voice selected voices everyone background noise overlap speaker filter enroll record add voice sample rename delete",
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
            label: "ElevenLabs key and voice",
            targetId: "speech-output-title",
            keywords: "conversation hands-free Flash speech audio microphone quota billing",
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
        ],
      },
      {
        page: "screen-capture",
        label: "Screen Capture",
        description: "Screenshot attachments",
        introduction: "Capture and annotate your screen directly into a chat draft.",
        settings: [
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
        description: "Personal agent guidance and automatic workflow messages",
        introduction: "Set personal agent instructions and customize Cake's workflow messages.",
        settings: [
          {
            label: "Post-process prompts on send",
            targetId: "setting-post-process-prompts",
            keywords: "composer utility model cleanup typed dictated message before delivery",
          },
          {
            label: "Global custom instructions",
            targetId: "setting-global-custom-instructions",
            keywords: "personal system prompt agent universal everywhere",
          },
          {
            label: "Durable-chat instructions",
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
        description: "Global workflow labels",
        introduction: "Create the labels available across all projects.",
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
            label: "Conversation identity tab",
            targetId: "setting-conversation-identity",
            keywords: "breadcrumb title chat composer bottom footer dock show hide",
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
        description: "Keyboard shortcuts",
        introduction: "Customize Cake's application shortcuts. Changes take effect immediately.",
        settings: [
          {
            label: "Keyboard shortcuts",
            targetId: "hotkeys-title",
            keywords: "keys bindings commands",
          },
        ],
      },
    ],
  },
];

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
        `${page.label} ${page.description ?? ""} ${setting.label} ${setting.keywords ?? ""}`,
      );
      return terms.every((term) => searchable.some((word) => word.includes(term)));
    });
    return items.length > 0 ? [{ page: page.page, label: page.label, items }] : [];
  });
}
