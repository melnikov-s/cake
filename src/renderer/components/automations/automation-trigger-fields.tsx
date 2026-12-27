import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../../stores/RootStore";
import { Select } from "../ui/select";
import { SegmentedControlGroup, SegmentedControlButton } from "../ui/segmented-control";
import { AutomationScheduleFields } from "./automation-schedule-fields";
import { AutomationEventFilters } from "./automation-event-filters";
import { AutomationWebhookFields } from "./automation-webhook-fields";
import {
  conditionKinds,
  emptyCondition,
  TriggerConditionFields,
} from "../trigger-condition-fields";

export const eventKinds = [
  { value: "user-message-received", label: "User message received" },
  { value: "assistant-response-completed", label: "Assistant response completed" },
  { value: "session-created", label: "Session created" },
] as const;

export const AutomationTriggerFields = observer(function AutomationTriggerFields() {
  const editor = useStore(RootStore).automationsStore.editor;
  const definition = editor.definition;
  if (!definition) return null;
  const trigger = definition.trigger;
  const filter = trigger._tag === "Event" ? trigger.filter : undefined;
  const condition = trigger._tag === "Condition" ? trigger.condition : undefined;
  return (
    <section className="grid gap-3 border-t border-border/65 pt-4" aria-label="Trigger">
      <div className="flex items-center gap-3 text-xs">
        <h2 className="w-24 shrink-0 font-medium">Trigger</h2>
        <SegmentedControlGroup aria-label="Trigger kind" className="w-fit">
          <SegmentedControlButton
            active={trigger._tag === "Event" || trigger._tag === "Condition"}
            onClick={() => {
              if (trigger._tag !== "Event" && trigger._tag !== "Condition")
                editor.patch({
                  trigger: {
                    _tag: "Event",
                    filter: {
                      event: "assistant-response-completed",
                      scope: definition.context,
                      sessionKinds: editor.eventSessionKinds,
                    },
                  },
                });
            }}
          >
            Event
          </SegmentedControlButton>
          <SegmentedControlButton
            active={trigger._tag === "Schedule"}
            onClick={() => {
              if (trigger._tag !== "Schedule")
                editor.patch({
                  trigger: {
                    _tag: "Schedule",
                    schedule: {
                      _tag: "Interval",
                      everySeconds: 86400,
                      startsAt: new Date(Date.now() + 3600000).toISOString(),
                    },
                  },
                });
            }}
          >
            Schedule
          </SegmentedControlButton>
          <SegmentedControlButton
            active={trigger._tag === "Webhook"}
            onClick={() => {
              if (trigger._tag !== "Webhook")
                editor.patch({
                  trigger: {
                    _tag: "Webhook",
                    filter: {
                      event: "pull_request_review",
                      repository: "",
                      action: "submitted",
                      fields: ["title", "reviewer", "state"],
                    },
                  },
                });
            }}
          >
            GitHub webhook
          </SegmentedControlButton>
        </SegmentedControlGroup>
      </div>
      {filter || condition ? (
        <>
          <label className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-3 text-xs">
            <span className="text-muted-foreground">When</span>
            <Select
              aria-label="Automation event"
              value={condition?._tag ?? filter?.event}
              onChange={(event) => {
                const { value } = event.currentTarget;
                const kind = eventKinds.find((kind) => kind.value === value);
                const conditionKind = conditionKinds.find((kind) => kind.value === value);
                if (kind) {
                  const next = {
                    scope: definition.context,
                    sessionKinds: editor.eventSessionKinds,
                    ...filter,
                    event: kind.value,
                  };
                  if (kind.value === "session-created") delete next.contentContains;
                  editor.patch({ trigger: { _tag: "Event", filter: next } });
                } else if (conditionKind)
                  editor.patch({
                    trigger: {
                      _tag: "Condition",
                      condition: emptyCondition(
                        conditionKind.value,
                        definition.context._tag === "Project"
                          ? definition.context.projectPath
                          : undefined,
                      ),
                    },
                  });
              }}
            >
              {eventKinds.map((kind) => (
                <option key={kind.value} value={kind.value}>
                  {kind.label}
                </option>
              ))}
              {conditionKinds.map((kind) => (
                <option key={kind.value} value={kind.value}>
                  {kind.label}
                </option>
              ))}
            </Select>
          </label>
          {condition ? (
            <TriggerConditionFields
              condition={condition}
              onChange={(next) => editor.patch({ trigger: { _tag: "Condition", condition: next } })}
            />
          ) : (
            <AutomationEventFilters />
          )}
        </>
      ) : trigger._tag === "Webhook" ? (
        <AutomationWebhookFields filter={trigger.filter} />
      ) : (
        <AutomationScheduleFields />
      )}
    </section>
  );
});
