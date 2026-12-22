import { observer } from "r-state-tree/react";
import { integrationIconNames } from "../../contracts/integrations/icons";
import type { IntegrationPluginInfo } from "../../contracts/integrations/plugins";
import { integrationIcons } from "../lib/integration-icons";
import type { IntegrationsStore } from "../stores/IntegrationsStore";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { IntegrationIcon } from "./ui/integration-icon";
import { Popover, PopoverContent, PopoverIconTrigger } from "./ui/popover";

/** The icon that marks an integration's sessions, and the choices for it. */
export const IntegrationIconPicker = observer(function IntegrationIconPicker({
  integrations,
  entry,
}: {
  integrations: IntegrationsStore;
  entry: IntegrationPluginInfo;
}) {
  const { id, name, icon, iconChosen } = entry;
  return (
    <Popover>
      <PopoverIconTrigger tooltip="Choose icon" ariaLabel={`Choose icon for ${name}`}>
        <IntegrationIcon integration={entry} decorative className="size-6 rounded-md" />
      </PopoverIconTrigger>
      <PopoverContent align="start" aria-label={`Icon for ${name}`} className="grid gap-2">
        <div className="grid grid-cols-6 gap-1">
          {integrationIconNames.map((choice) => (
            <IconButton
              key={choice}
              tooltip={integrationIcons[choice].label}
              aria-pressed={icon === choice}
              className="size-9 aria-pressed:bg-muted aria-pressed:ring-2 aria-pressed:ring-ring aria-pressed:hover:bg-muted"
              disabled={integrations.saving}
              onClick={() => void integrations.setIcon(id, choice)}
            >
              <IntegrationIcon
                integration={{ name: integrationIcons[choice].label, icon: choice }}
                decorative
                className="size-6 rounded-md"
              />
            </IconButton>
          ))}
        </div>
        <div className="flex justify-between gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={integrations.saving}
            onClick={() => void integrations.chooseIconImage(id)}
          >
            Choose image…
          </Button>
          {iconChosen && (
            <Button
              size="sm"
              variant="ghost"
              disabled={integrations.saving}
              onClick={() => void integrations.setIcon(id, null)}
            >
              Reset
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
});
