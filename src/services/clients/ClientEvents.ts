import { Context, type Stream } from "effect";
import type { CakeEvent } from "../../contracts/application/cake-rpc-contract";

export type FocusedCakeEvent<Types extends CakeEvent["type"]> = Extract<
  CakeEvent,
  { readonly type: Types }
>;

/** Process-scoped, transient client delivery; subscription lifetimes belong to RPC consumers. */
export interface ClientEventsService {
  /** Synchronous callback boundary. False means no current recipient subscription accepts this event. */
  readonly sendTo: (connectionId: number, event: CakeEvent) => boolean;
  /** Whether this window has listened for window requests. Until then it is still loading. */
  readonly hasListenedForSurfaces: (connectionId: number) => boolean;
  readonly broadcast: (event: CakeEvent) => void;
  readonly application: (
    connectionId: number,
  ) => Stream.Stream<
    FocusedCakeEvent<
      | "interview-requested"
      | "interview-closed"
      | "changelog-snapshot"
      | "complete"
      | "fatal"
      | "notification"
      | "provider-auth-notice"
      | "agent-action-notice"
      | "auto-merge-landed"
      | "integration-plugins-changed"
      | "models-catalog-changed"
      | "pi-settings-changed"
      | "extension-ui-intent"
      | "project-session-control-requested"
      | "window-control-requested"
      | "settings-helper-call-requested"
      | "browser-native-requested"
      | "widget-capture-requested"
      | "screen-capture-requested"
      | "application-hotkey-input"
      | "voice-stop-requested"
      | "cake-link-open-requested"
      | "cake-menu-requested"
      | "cake-chat-overlay-requested"
      | "cake-chat-overlay-shown"
      | "browser-entered"
      | "browser-state-changed"
      | "browser-element-selected"
      | "renderer-events-ready"
    >
  >;
  readonly artifacts: (
    connectionId: number,
  ) => Stream.Stream<
    FocusedCakeEvent<
      | "artifact-state-invalidated"
      | "artifact-execution-invalidated"
      | "widget-templates-invalidated"
      | "artifact-updated"
      | "artifact-catalog-invalidated"
      | "message-board-invalidated"
      | "widget-view-tool-requested"
      | "ui-request"
      | "ui-request-settled"
      | "renderer-events-ready"
    >
  >;
  readonly terminals: (
    connectionId: number,
  ) => Stream.Stream<FocusedCakeEvent<"terminal-toggle-requested" | "renderer-events-ready">>;
  readonly vscode: (
    connectionId: number,
  ) => Stream.Stream<
    FocusedCakeEvent<
      | "embedded-editor-navigation-reveal"
      | "embedded-editor-toggle-mode-requested"
      | "embedded-editor-selection"
      | "embedded-editor-back-to-agent"
      | "embedded-editor-annotation-opened"
      | "embedded-editor-toggle-chat"
      | "embedded-editor-toggle-sidebar"
      | "embedded-editor-selection-cleared"
      | "embedded-editor-annotation-requested"
      | "embedded-editor-side-chat-requested"
      | "renderer-events-ready"
    >
  >;
  readonly surfaces: (
    connectionId: number,
  ) => Stream.Stream<
    FocusedCakeEvent<
      | "screen-capture-attachment-requested"
      | "fullscreen-surface-close-requested"
      | "window-state-flush-requested"
      | "renderer-events-ready"
    >
  >;
}

export class ClientEvents extends Context.Service<ClientEvents, ClientEventsService>()(
  "cake/services/clients/ClientEvents",
) {}
