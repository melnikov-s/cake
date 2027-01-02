import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../../stores/RootStore";
import { useFormRecording } from "../form-recording";
import { Callout } from "../ui/callout";
import { LoadingState } from "../ui/loading-state";
import { AutomationFormTitle, AutomationTitleRow } from "./automation-breadcrumb";
import { AutomationDefinition } from "./automation-definition";

/** The form for a new or a saved automation, in place of the conversation. */
export const AutomationFormSurface = observer(function AutomationFormSurface() {
  const { editor } = useStore(RootStore).automationsStore;
  const recording = useFormRecording();
  return (
    <div className="flex h-full min-h-0 flex-col" data-slot="automation-form">
      <AutomationTitleRow>
        <AutomationFormTitle />
      </AutomationTitleRow>
      {editor.error && (
        <Callout variant="error" role="alert" className="mx-6 mt-4">
          {editor.error}
        </Callout>
      )}
      {editor.definition ? (
        <AutomationDefinition recording={recording} />
      ) : (
        !editor.error && (
          <div className="p-6">
            <LoadingState label="Loading automation" />
          </div>
        )
      )}
      {recording.confirmation}
    </div>
  );
});
