import type { InlineWidgetLanguage } from "./inline-widget-contract";
import type { WidgetBrowserOutput } from "./widget-browser-output";

/** A skill-supplied renderer prepared before the session accepts drawing requests. */
export interface WidgetTemplate {
  readonly language: InlineWidgetLanguage;
  readonly source: string;
  readonly browser: WidgetBrowserOutput;
  readonly generationSessionId?: string;
}

/** What an agent can do when a skill's template can't be used. */
export const withoutTemplate =
  "Write the widget with widgets.present, or copy an existing one with reference instead of template.";

/** Templates prepared up front, before the session accepts requests. */
export type ResolveWidgetTemplate = (skill: string) => WidgetTemplate;
/** An operation's view: a session may also prepare a template on first use. */
export type LoadWidgetTemplate = (skill: string) => WidgetTemplate | Promise<WidgetTemplate>;
