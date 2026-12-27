import { observer } from "r-state-tree/react";
import { describeSharedRun } from "../../contracts/conversations/shared-run";
import type { SharedRunPromptStore } from "../stores/SharedRunPromptStore";
import { StopWorkDialog } from "./stop-work-dialog";

/** Asked only when a stop would end other people's work too. */
export const SharedRunDialog = observer(function SharedRunDialog({
  store,
}: {
  store: SharedRunPromptStore;
}) {
  const { run } = store;
  if (!run) return null;
  const sending = store.purpose === "send";
  return (
    <StopWorkDialog
      title={sending ? "Stop this shared run and send?" : "Stop this shared run?"}
      keep="Keep running"
      stop={sending ? "Stop and send" : "Stop run"}
      stopping={store.confirming}
      onKeep={() => store.dismiss()}
      onStop={() => void store.confirm()}
    >
      {store.changed && <p>Someone joined while you were deciding.</p>}
      <p>{describeSharedRun(run)} Stopping it ends their work too.</p>
    </StopWorkDialog>
  );
});
