import { useState } from "react";
import type { ProjectIcon } from "../../../contracts/application/application-data";
import type { IntegrationIdentity } from "../../../contracts/integrations/icons";
import { sessionLabelPalette } from "../../../utils/session-label-palette";
import { integrationIcons } from "../../lib/integration-icons";
import { cn } from "../../lib/utils";
import { PlugIcon } from "./icons";

/** The one way to show which integration something runs on. Pi has no identity, so no icon.
 * Images are only ever decoded as images; a missing or broken one becomes a plug. */
export function IntegrationIcon({
  integration: { name, icon },
  decorative = false,
  className,
}: {
  integration: IntegrationIdentity;
  /** The name is already said nearby. */
  decorative?: boolean;
  className?: string;
}) {
  const [broken, setBroken] = useState<ProjectIcon>();
  const image = icon instanceof Object && icon !== broken ? icon : undefined;
  const drawn = icon === undefined || icon instanceof Object ? undefined : integrationIcons[icon];
  const Glyph = drawn?.Glyph ?? PlugIcon;
  return (
    <span
      data-slot="integration-icon"
      data-icon={image ? "image" : drawn ? icon : "fallback"}
      data-session-label-color={image || !drawn ? undefined : sessionLabelPalette[drawn.color]}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : name}
      data-tooltip={name}
      className={cn(
        "inline-grid size-4 shrink-0 place-items-center overflow-hidden rounded-[4px] [&>svg]:size-3/4 [&>svg]:stroke-[2.4]",
        !image &&
          (drawn
            ? "bg-[color-mix(in_oklab,currentColor,black_18%)] text-[attr(data-session-label-color_type(<color>))] [&>svg]:text-white"
            : "bg-muted text-muted-foreground"),
        className,
      )}
    >
      {image ? (
        <img
          className="size-full object-contain"
          src={`data:${image.mimeType};base64,${image.data}`}
          alt=""
          aria-hidden="true"
          onError={() => setBroken(image)}
        />
      ) : (
        <Glyph />
      )}
    </span>
  );
}
