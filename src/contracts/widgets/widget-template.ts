import { Schema } from "effect";
import type { InlineWidgetLanguage } from "./inline-widget-contract";
import type { WidgetBrowserOutput } from "./widget-browser-output";

/** A widget program that is ready to use, from a skill or from Cake's own templates. */
export interface WidgetTemplate {
  readonly language: InlineWidgetLanguage;
  readonly source: string;
  readonly browser: WidgetBrowserOutput;
  readonly generationSessionId?: string;
  /** One of Cake's own templates, read and compiled for this call. */
  readonly library?: true;
}

/** The template that a widget's source came from. It applies only while the source has this digest. */
export const WidgetTemplateOrigin = Schema.Struct({
  skill: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  sourceDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
export type WidgetTemplateOrigin = typeof WidgetTemplateOrigin.Type;

/** There is no template with this name. */
export class WidgetTemplateMissing extends Error {}

/** What an agent that wants a new widget can do when a skill's template can't be used. */
export const withoutTemplate =
  "Write the widget with widgets.present, or copy an existing one with reference instead of template.";

/** Templates prepared up front, before the session accepts requests. */
export type ResolveWidgetTemplate = (skill: string) => WidgetTemplate;
/**
 * An operation's view: a session may also prepare a template on first use.
 * `current` reads and compiles the skill's files again instead of using what the session prepared.
 */
export type LoadWidgetTemplate = (
  skill: string,
  options?: { readonly current?: boolean },
) => WidgetTemplate | Promise<WidgetTemplate>;
