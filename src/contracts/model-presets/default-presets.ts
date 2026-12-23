import type { TemporaryModelDefault } from "../application/application-data";

interface DefaultPresets {
  /** The go-to preset, used whenever no temporary default applies. */
  readonly defaultPresetId?: string | undefined;
  /** Newest first. */
  readonly temporaryDefaults?: readonly TemporaryModelDefault[] | undefined;
}

export const isActiveDefault = ({ until }: TemporaryModelDefault, now: number) =>
  until === undefined || Date.parse(until) > now;

/** Every preset that can be the default right now: the first applies, the go-to comes last. */
export function defaultPresetOrder(
  { defaultPresetId, temporaryDefaults = [] }: DefaultPresets,
  now: number,
): readonly string[] {
  const temporary = temporaryDefaults
    .filter((entry) => isActiveDefault(entry, now))
    .map((entry) => entry.presetId);
  return defaultPresetId === undefined ? temporary : [...temporary, defaultPresetId];
}
