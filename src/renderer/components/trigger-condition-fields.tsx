import { useEffect, type ReactNode } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { TriggerCondition, WatchedSession } from "../../contracts/triggers/trigger-data";
import { intervalUnit } from "../lib/automation-schedule";
import { meaningfulSessionTitle, SESSION_NAME_UNAVAILABLE } from "../lib/session-source-label";
import { RootStore } from "../stores/RootStore";
import { DismissibleChip } from "./ui/dismissible-chip";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Textarea } from "./ui/textarea";

type ConditionKind = TriggerCondition["_tag"];

export const conditionKinds: readonly { value: ConditionKind; label: string }[] = [
  { value: "PlanLimitHit", label: "A plan hits its limit" },
  { value: "PlanLimitReset", label: "A plan’s limit resets" },
  { value: "SessionFinished", label: "A session finishes" },
  { value: "SessionMerged", label: "A session’s work merges" },
  { value: "GroupFinished", label: "A group of sessions finishes" },
  { value: "Check", label: "A script finds something" },
];

/** A condition to fill in. It is saved only once it is complete. */
export function emptyCondition(kind: ConditionKind, directory = ""): TriggerCondition {
  switch (kind) {
    case "PlanLimitHit":
    case "PlanLimitReset":
      return { _tag: kind, plan: { id: "", name: "" } };
    case "SessionFinished":
    case "SessionMerged":
      return { _tag: kind, session: { sessionId: "", title: "" } };
    case "GroupFinished":
      return { _tag: kind, name: "", sessions: [] };
    case "Check":
      return { _tag: kind, script: "", directory, everySeconds: 300 };
  }
}

export function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-3 text-xs">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

/** What to fill in for the chosen kind of condition. Choosing the kind belongs to the form. */
export const TriggerConditionFields = observer(function TriggerConditionFields({
  condition,
  onChange,
  excludeSessionId,
}: {
  condition: TriggerCondition;
  onChange(condition: TriggerCondition): void;
  /** The chat that gets the message can't wait for its own end. */
  excludeSessionId?: string;
}) {
  switch (condition._tag) {
    case "PlanLimitHit":
    case "PlanLimitReset":
      return <PlanField condition={condition} onChange={onChange} />;
    case "SessionFinished":
    case "SessionMerged":
      return (
        <FieldRow label="Session">
          <SessionSelect
            label="Session"
            placeholder="Choose a session"
            selected={condition.session}
            exclude={excludeSessionId ? [excludeSessionId] : []}
            onSelect={(session) => onChange({ ...condition, session })}
          />
        </FieldRow>
      );
    case "GroupFinished": {
      const { sessions } = condition;
      return (
        <>
          <FieldRow label="Group name">
            <Input
              aria-label="Group name"
              value={condition.name}
              onChange={(event) => onChange({ ...condition, name: event.currentTarget.value })}
            />
          </FieldRow>
          <FieldRow label="Sessions">
            <SessionSelect
              label="Add session"
              placeholder="Add a session"
              exclude={[
                ...(excludeSessionId ? [excludeSessionId] : []),
                ...sessions.map(({ sessionId }) => sessionId),
              ]}
              onSelect={(session) => onChange({ ...condition, sessions: [...sessions, session] })}
            />
          </FieldRow>
          {sessions.length > 0 && (
            <div className="flex flex-wrap gap-2 pl-[6.75rem]">
              {sessions.map(({ sessionId, title }) => (
                <DismissibleChip
                  key={sessionId}
                  className="max-w-56"
                  removeLabel={`Remove ${title}`}
                  onRemove={() =>
                    onChange({
                      ...condition,
                      sessions: sessions.filter((session) => session.sessionId !== sessionId),
                    })
                  }
                >
                  {title}
                </DismissibleChip>
              ))}
            </div>
          )}
        </>
      );
    }
    case "Check": {
      const { everySeconds } = condition;
      const unit = Math.max(60, intervalUnit(everySeconds));
      const every = (seconds: number) =>
        onChange({ ...condition, everySeconds: Math.min(86_400, Math.max(60, seconds)) });
      return (
        <>
          <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3 text-xs">
            <span className="pt-2 text-muted-foreground">Script</span>
            <div className="grid gap-1">
              <Textarea
                aria-label="Script"
                font="mono"
                rows={4}
                spellCheck={false}
                value={condition.script}
                onChange={(event) => onChange({ ...condition, script: event.currentTarget.value })}
              />
              <p className="text-muted-foreground">Fires when it succeeds and prints something.</p>
            </div>
          </div>
          <FieldRow label="Folder">
            <Input
              aria-label="Folder"
              className="font-mono"
              placeholder="/path/to/folder"
              value={condition.directory}
              onChange={(event) => onChange({ ...condition, directory: event.currentTarget.value })}
            />
          </FieldRow>
          <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-3 text-xs">
            <span className="text-muted-foreground">Every</span>
            <div className="flex gap-2">
              <Input
                type="number"
                aria-label="Check interval"
                min={1}
                max={86_400 / unit}
                value={everySeconds / unit}
                onChange={(event) => every(Math.round(Number(event.currentTarget.value)) * unit)}
              />
              <Select
                aria-label="Check interval unit"
                value={unit}
                onChange={(event) =>
                  every((everySeconds / unit) * Number(event.currentTarget.value))
                }
              >
                <option value={60}>minutes</option>
                <option value={3_600}>hours</option>
                {unit === 86_400 && <option value={86_400}>days</option>}
              </Select>
            </div>
          </div>
        </>
      );
    }
  }
});

const PlanField = observer(function PlanField({
  condition,
  onChange,
}: {
  condition: Extract<TriggerCondition, { _tag: "PlanLimitHit" | "PlanLimitReset" }>;
  onChange(condition: TriggerCondition): void;
}) {
  const store = useStore(RootStore).triggerPlansStore;
  useEffect(() => void store.load(), [store]);
  const { plan } = condition;
  const plans =
    !plan.id || store.plans.some(({ id }) => id === plan.id) ? store.plans : [plan, ...store.plans];
  return (
    <>
      <FieldRow label="Plan">
        <Select
          aria-label="Plan"
          value={plan.id}
          onChange={(event) => {
            const next = plans.find(({ id }) => id === event.currentTarget.value);
            if (next) onChange({ ...condition, plan: next });
          }}
        >
          <option value="" disabled>
            Choose a plan
          </option>
          {plans.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      </FieldRow>
      {store.error ? (
        <p className="pl-[6.75rem] text-xs text-destructive">{store.error}</p>
      ) : (
        store.loaded &&
        plans.length === 0 && (
          <p className="pl-[6.75rem] text-xs text-muted-foreground">
            No connected plan reports its limits.
          </p>
        )
      )}
    </>
  );
});

const SessionSelect = observer(function SessionSelect({
  label,
  placeholder,
  selected,
  exclude,
  onSelect,
}: {
  label: string;
  placeholder: string;
  selected?: WatchedSession;
  exclude: readonly string[];
  onSelect(session: WatchedSession): void;
}) {
  const root = useStore(RootStore);
  const sessions = root.sessionCatalogStore.sessions
    .filter((session) => !session.pending && !exclude.includes(session.sessionId))
    .map(({ sessionId, title, projectPath }) => ({
      sessionId,
      title: meaningfulSessionTitle(title, sessionId) ?? SESSION_NAME_UNAVAILABLE,
      project: root.projectCatalogStore.nameForPath(projectPath),
    }));
  if (selected?.sessionId && !sessions.some(({ sessionId }) => sessionId === selected.sessionId))
    sessions.unshift({ ...selected, project: "Selected" });
  return (
    <Select
      aria-label={label}
      value={selected?.sessionId ?? ""}
      onChange={(event) => {
        const session = sessions.find(({ sessionId }) => sessionId === event.currentTarget.value);
        if (session) onSelect({ sessionId: session.sessionId, title: session.title });
      }}
    >
      <option value="" disabled>
        {placeholder}
      </option>
      {[...new Set(sessions.map(({ project }) => project))].map((project) => (
        <optgroup key={project} label={project}>
          {sessions
            .filter((session) => session.project === project)
            .map(({ sessionId, title }) => (
              <option key={sessionId} value={sessionId}>
                {title}
              </option>
            ))}
        </optgroup>
      ))}
    </Select>
  );
});
