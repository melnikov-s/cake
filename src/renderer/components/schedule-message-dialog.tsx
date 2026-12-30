import { useEffect, useId, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { localDateTime } from "../lib/automation-schedule";
import { RootStore } from "../stores/RootStore";
import type { ScheduleMessageDraft, ScheduleMessageStore } from "../stores/ScheduleMessageStore";
import { useFormRecording } from "./form-recording";
import {
  conditionKinds,
  emptyCondition,
  FieldRow,
  TriggerConditionFields,
} from "./trigger-condition-fields";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { DialogBackdrop, DialogContent, DialogFooter, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Textarea } from "./ui/textarea";

/** Opened by `/schedule` without arguments. */
export const ScheduleMessageDialog = observer(function ScheduleMessageDialog({
  store,
}: {
  store: ScheduleMessageStore;
}) {
  return store.draft ? <ScheduleMessageForm store={store} draft={store.draft} /> : null;
});

const instant = (local: string) => {
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

const ScheduleMessageForm = observer(function ScheduleMessageForm({
  store,
  draft,
}: {
  store: ScheduleMessageStore;
  draft: ScheduleMessageDraft;
}) {
  const root = useStore(RootStore);
  const titleId = useId();
  const recording = useFormRecording();
  const close = () => recording.leave(() => store.close());
  // Read before the dialog takes the focus, to give it back.
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    },
    [opener],
  );
  const { condition } = draft;
  const directory =
    store.directory ??
    root.cakeChatCatalogModel.sessions.find((chat) => chat.sessionId === store.sessionId)
      ?.projectPath;
  return (
    <DialogBackdrop aria-labelledby={titleId} onClose={close}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogTitle id={titleId}>Schedule a message</DialogTitle>
        <fieldset disabled={store.saving} className="mt-4 grid min-w-0 gap-3">
          <Textarea
            dictation
            autoFocus
            aria-label="Message"
            data-dictation-submission-owner={recording.owner}
            rows={3}
            placeholder={draft.presetId ? "Message, or empty to only change the model" : "Message"}
            value={draft.text}
            onChange={(event) => store.patch({ text: event.currentTarget.value })}
          />
          <FieldRow label="When">
            <Select
              aria-label="When"
              value={condition?._tag ?? "time"}
              onChange={(event) => {
                const kind = conditionKinds.find(
                  ({ value }) => value === event.currentTarget.value,
                );
                store.patch({ condition: kind && emptyCondition(kind.value, directory) });
              }}
            >
              <option value="time">At a time</option>
              {conditionKinds.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </FieldRow>
          {condition ? (
            <>
              <TriggerConditionFields
                condition={condition}
                excludeSessionId={store.sessionId}
                onChange={(next) => store.patch({ condition: next })}
              />
              <FieldRow label="Repeat">
                <Select
                  aria-label="Repeat"
                  value={draft.repeat ? "each" : "once"}
                  onChange={(event) =>
                    store.patch({ repeat: event.currentTarget.value === "each" })
                  }
                >
                  <option value="once">Only once</option>
                  <option value="each">Each time</option>
                </Select>
              </FieldRow>
              <FieldRow label="Give up">
                <Input
                  type="datetime-local"
                  aria-label="Give up"
                  value={draft.until === undefined ? "" : localDateTime(draft.until)}
                  onChange={(event) => store.patch({ until: instant(event.currentTarget.value) })}
                />
              </FieldRow>
            </>
          ) : (
            <FieldRow label="Time">
              <Input
                type="datetime-local"
                aria-label="Time"
                value={localDateTime(draft.sendAt)}
                onChange={(event) => {
                  const sendAt = instant(event.currentTarget.value);
                  if (sendAt) store.patch({ sendAt });
                }}
              />
            </FieldRow>
          )}
          <FieldRow label="Model">
            <Select
              aria-label="Model"
              value={draft.presetId}
              onChange={(event) => store.patch({ presetId: event.currentTarget.value })}
            >
              <option value="">Keep the current model</option>
              {store.presets.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </FieldRow>
        </fieldset>
        {store.error && (
          <Callout variant="error" role="alert" className="mt-3">
            {store.error}
          </Callout>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={store.saving} onClick={close}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={!store.canSubmit && !recording.active}
            onClick={() => recording.submit(() => void store.submit())}
          >
            {store.saving ? "Scheduling…" : "Schedule"}
          </Button>
        </DialogFooter>
      </DialogContent>
      {recording.confirmation}
    </DialogBackdrop>
  );
});
