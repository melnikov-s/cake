import { Schema } from "effect";
import type { JsonValue } from "../serialization/json-contract";
import type { InlineWidgetLanguage } from "./inline-widget-contract";
import type { WidgetTemplate } from "./widget-template";

/** Also the name of the template's folder, so it can't be a path or a hidden folder. */
export const WidgetTemplateName = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/),
).annotate({ description: "Lowercase letters, digits and hyphens." });

interface WidgetTemplateSummary {
  readonly name: string;
  /** One line that tells an agent when to use the template. */
  readonly description: string;
}

export interface WidgetTemplateDraft extends WidgetTemplateSummary {
  readonly instructions: string;
  readonly language: InlineWidgetLanguage;
  readonly source: string;
  readonly guide?: string;
  readonly commands?: string;
  /** Saved state that shows the data format. */
  readonly sample: JsonValue;
}

interface SavedWidgetTemplate extends Omit<WidgetTemplateDraft, "sample"> {
  /** Absent in a folder that was put there by hand without sample.json. */
  readonly sample?: JsonValue;
  readonly folder: string;
  /** Number of the current version. It keeps this number once it is replaced or removed. */
  readonly version: number;
  /** Newest first. */
  readonly previousVersions: ReadonlyArray<number>;
}

interface WidgetTemplateSave {
  readonly version: number;
  /** Absent if there was no current version. */
  readonly replacedVersion?: number;
}

interface WidgetTemplateListing {
  readonly templates: ReadonlyArray<WidgetTemplateSummary>;
  /** Names without a current version that still have previous ones. */
  readonly removed: ReadonlyArray<string>;
}

/** Checked before the work of a change, and again in the same step that saves it. */
export function assertWidgetTemplateVersion(
  name: string,
  current: number | undefined,
  expected: number,
) {
  if (current === expected) return;
  throw new Error(
    `Widget template ${JSON.stringify(name)} ${current === undefined ? "has no current version" : `is at version ${current}`}; expected ${expected}. Nothing was saved. Read it again with widgets.templates.read.`,
  );
}

/** Cake's own widget templates, which every chat and session can use. */
export interface WidgetTemplateLibrary {
  list(): Promise<WidgetTemplateListing>;
  read(name: string): Promise<SavedWidgetTemplate | undefined>;
  /** Reads and compiles the current files. */
  load(name: string): Promise<WidgetTemplate | undefined>;
  /** With `expectedVersion`, rejects unless that is still the current version. */
  save(draft: WidgetTemplateDraft, expectedVersion?: number): Promise<WidgetTemplateSave>;
  /** Makes a previous version current again, the newest unless `version` names one. */
  restore(
    name: string,
    version?: number,
  ): Promise<{ readonly restored: number; readonly replaced?: number }>;
  /** Returns the number under which the removed version was kept. */
  remove(name: string): Promise<number>;
}
