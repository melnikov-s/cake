import { observer } from "r-state-tree/react";
import { describeBackgroundWork } from "../../contracts/conversations/background-work";
import type { ChatConfigurationStore } from "../stores/ChatConfigurationStore";
import { StopWorkDialog } from "./stop-work-dialog";

/** Asked only when another model would end what the current one runs in the background. */
export const ModelSwitchDialog = observer(function ModelSwitchDialog({
  configuration,
}: {
  configuration: ChatConfigurationStore;
}) {
  const { workToStop } = configuration;
  if (!workToStop) return null;
  return (
    <StopWorkDialog
      title="Change the model and stop background work?"
      keep="Keep current model"
      stop="Change model"
      onKeep={() => configuration.keepModel()}
      onStop={() => void configuration.confirmSwitch()}
    >
      <p>
        The current model still has {describeBackgroundWork(workToStop)} running. The new model
        starts with your next message. That stops them, and their unfinished work is lost.
      </p>
    </StopWorkDialog>
  );
});
