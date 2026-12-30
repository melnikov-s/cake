import { observer } from "r-state-tree/react";
import type { AppearanceKey } from "../../../contracts/application/appearance";
import type { AppearanceSettingsStore } from "../../stores/AppearanceSettingsStore";
import { Button } from "../ui/button";

/** Shows that a setting was changed on this device, and makes it follow Cake again. */
export const SettingsFollowCake = observer(function SettingsFollowCake({
  appearance,
  setting,
  label,
}: {
  appearance: AppearanceSettingsStore;
  setting: AppearanceKey;
  label: string;
}) {
  if (!appearance.isOwn(setting)) return null;
  return (
    <Button
      variant="link"
      size="inline"
      // A bigger touch target than the text, without a taller row.
      className="relative w-fit shrink-0 touch:after:absolute touch:after:-inset-x-2 touch:after:-inset-y-3.5"
      aria-label={`Use Cake's setting for ${label}`}
      onClick={() => appearance.follow(setting)}
    >
      Use Cake’s setting
    </Button>
  );
});
