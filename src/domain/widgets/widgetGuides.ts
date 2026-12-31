import { Effect } from "effect";
import type { CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";
import type { WidgetCommands } from "../../contracts/widgets/widget-commands";
import type { WidgetTemplate } from "../../contracts/widgets/widget-template";
import { prepareWidgetCommands } from "../../services/pi/live/WidgetCommandSandbox";

type WidgetPayload = Extract<CakeArtifactV1, { kind: "widget" }>["payload"];

/** What a publication changes for agents. Left out, a part stays; null removes it. */
export interface WidgetGuideChange {
  readonly guide?: string | null;
  readonly commands?: WidgetCommands | null;
}

export function withGuide(
  payload: WidgetPayload,
  { guide = payload.guide ?? null, commands = payload.commands ?? null }: WidgetGuideChange,
): WidgetPayload {
  const { guide: _guide, commands: _commands, ...rest } = payload;
  return {
    ...rest,
    ...(guide === null ? null : { guide }),
    ...(commands === null ? null : { commands }),
  };
}

/** Checks the commands that a call or template has. Call it before any other work, so that it fails early. */
export async function prepareGuide(
  sent: { readonly guide?: string | null; readonly commands?: string | null },
  signal: AbortSignal,
): Promise<WidgetGuideChange> {
  const { guide, commands } = sent;
  return {
    ...(guide === undefined ? null : { guide }),
    ...(commands === undefined
      ? null
      : {
          commands:
            commands === null
              ? null
              : await Effect.runPromise(prepareWidgetCommands(commands), { signal }),
        }),
  };
}

/** Whether an update from the template would change neither. It leaves what the template lacks. */
export const hasGuideOf = (
  payload: WidgetPayload,
  template: Pick<WidgetTemplate, "guide" | "commands">,
) =>
  (template.guide ?? payload.guide) === payload.guide &&
  (template.commands ?? payload.commands?.source) === payload.commands?.source;
