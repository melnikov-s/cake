import { useState, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { FullscreenSurface } from "@/components/fullscreen-surface";
import { Button } from "@/components/ui/button";
import { ClockIcon, RemoveIcon, RepeatIcon } from "@/components/ui/icons";
import { IconButton } from "@/components/ui/icon-button";
import { MetaList } from "@/components/ui/meta-list";
import { cn } from "@/lib/utils";
import type { ScheduledMessageInteractionStore } from "../stores/ScheduledMessageInteractionStore";
import {
  describeCheck,
  describeRepeat,
  describeWaiting,
  isChecking,
  isTimed,
  sentence,
  type WaitingMessage,
} from "../lib/waiting-message";
import { formatRepeatInterval, shortClock } from "../../utils/trigger-text";
import { describedTooltip } from "./ui/tooltip";

/** One row for each message that waits, for a time or an event. Each opens and can be cancelled. */
export const ScheduledRows = observer(function ScheduledRows({
  store,
  chat,
}: {
  store: ScheduledMessageInteractionStore;
  /** Names the chat of a row, in a list of more than one. */
  chat?: (message: WaitingMessage) => ReactNode;
}) {
  const [openedId, setOpenedId] = useState<string>();
  const opened = store.messages.find((message) => message.id === openedId);
  return (
    <>
      {store.messages.map((message) => (
        <ScheduledRow
          key={message.id}
          store={store}
          message={message}
          chat={chat?.(message)}
          onOpen={() => setOpenedId(message.id)}
        />
      ))}
      {opened && (
        <ScheduledDetail store={store} message={opened} onClose={() => setOpenedId(undefined)} />
      )}
    </>
  );
});

const ScheduledRow = observer(function ScheduledRow({
  store,
  message,
  chat,
  onOpen,
}: {
  store: ScheduledMessageInteractionStore;
  message: WaitingMessage;
  chat: ReactNode;
  onOpen(): void;
}) {
  const { text, model } = store.label(message);
  const name = model ? `${text} ${model}` : text;
  const check =
    message.trigger &&
    describeCheck(message.trigger, { now: store.now, active: isChecking(message) });
  return (
    <div
      className="flex items-start gap-1 rounded-md bg-muted/40 px-2 py-1.5 text-xs phone:items-center"
      role="listitem"
      {...describedTooltip(describeWaiting(message, store.now))}
    >
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
        <div className="flex min-h-6 flex-wrap items-center gap-y-0.5">
          <Button
            variant="ghost"
            className="h-auto min-w-0 flex-[1_1_160px] justify-start gap-x-2.5 gap-y-1 rounded-sm p-0 text-left text-sm font-normal text-foreground hover:bg-transparent phone:min-h-6"
            aria-label={`View scheduled message: ${name}`}
            onClick={onOpen}
          >
            <span className="shrink-0 text-muted-foreground" aria-hidden="true">
              <ClockIcon />
            </span>
            <span className="flex min-w-0 flex-1 gap-1">
              <span className="min-w-0 truncate">{text}</span>
              {model && <span className="shrink-0"> {model}</span>}
            </span>
          </Button>
          {/* The indent lines it up with the text when it wraps below. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 pl-6.5 text-muted-foreground">
            {chat}
            {(message.repeatEverySeconds !== undefined || message.trigger?.repeat) && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
                <RepeatIcon size={12} />
                {message.repeatEverySeconds === undefined
                  ? "each time"
                  : `every ${formatRepeatInterval(message.repeatEverySeconds)}`}
              </span>
            )}
            <time
              role="timer"
              className="tabular-nums"
              dateTime={message.pendingOccurrenceId ? undefined : message.sendAt}
            >
              {store.status(message)}
            </time>
          </div>
        </div>
        {check && <CheckFacts check={check} className="pl-6.5 text-muted-foreground" />}
      </div>
      {store.canCancel && (
        <IconButton
          iconSize="inline"
          tooltip="Cancel scheduled message"
          ariaLabel={`Cancel scheduled message: ${name}`}
          onClick={() => void store.cancel(message.id)}
        >
          <RemoveIcon />
        </IconButton>
      )}
    </div>
  );
});

/** How often a check runs, when it does next and last did, and what is wrong with it. */
export function CheckFacts({
  check,
  className,
}: {
  check: NonNullable<ReturnType<typeof describeCheck>>;
  className?: string;
}) {
  return (
    <span className={cn("grid min-w-0 grid-cols-1 tabular-nums", className)}>
      <MetaList items={[`Runs ${check.every}`, check.status, check.last]} />
      {check.failure && (
        <span className="line-clamp-2 break-words text-destructive" data-tooltip={check.failure}>
          Failing: {check.failure}
        </span>
      )}
    </span>
  );
}

/** The time left, or what is said instead of it, with the exact facts beside it. */
function NextTime({
  status,
  at,
  facts,
}: {
  status: string;
  at: string | undefined;
  facts: readonly (string | undefined)[];
}) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <time
        role="timer"
        dateTime={at}
        className="font-display text-xl font-semibold tracking-tight tabular-nums"
      >
        {sentence(status)}
      </time>
      <MetaList
        className="text-xs text-muted-foreground"
        items={[at && new Date(at).toLocaleString(), ...facts]}
      />
    </div>
  );
}

const ScheduledDetail = observer(function ScheduledDetail({
  store,
  message,
  onClose,
}: {
  store: ScheduledMessageInteractionStore;
  message: WaitingMessage;
  onClose(): void;
}) {
  const { trigger, text } = message;
  const model = store.modelName(message);
  const condition = trigger?.condition;
  const check = trigger && describeCheck(trigger, { now: store.now, active: isChecking(message) });
  const timed = isTimed(message);
  const facts: readonly (readonly [string, ReactNode])[] = [
    ["Model", text === undefined ? undefined : model],
    [
      "Sessions",
      condition?._tag === "GroupFinished" &&
        condition.sessions.map(({ title }) => title).join(", "),
    ],
    ["Gives up", trigger?.until && shortClock(trigger.until)],
    ["Folder", condition?._tag === "Check" && condition.directory],
    ["Check", check && !check.status && <MetaList items={[`Runs ${check.every}`, check.last]} />],
  ];
  const shown = facts.filter(([, value]) => Boolean(value));
  return (
    <FullscreenSurface
      eyebrow={trigger || timed ? undefined : "Scheduled message"}
      title={
        timed
          ? "Scheduled message"
          : trigger && !message.deliveryError
            ? sentence(store.status(message))
            : describeWaiting(message, store.now)
      }
      onClose={onClose}
    >
      <div className="grid gap-4">
        {timed && (
          <NextTime
            status={store.status(message)}
            at={message.sendAt}
            facts={[describeRepeat(message)]}
          />
        )}
        {check?.status && (
          <NextTime
            status={check.status}
            at={check.nextRunAt}
            facts={[`Runs ${check.every}`, check.last]}
          />
        )}
        {shown.length > 0 && (
          <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
            {shown.map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="break-words">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <Literal label={text === undefined ? "Model change" : check && "Message"}>
          {text ?? store.label(message).text}
        </Literal>
        {condition?._tag === "Check" && <Literal label="Script">{condition.script}</Literal>}
        {check?.failure && <Literal label="Last failure">{check.failure}</Literal>}
      </div>
    </FullscreenSurface>
  );
});

function Literal({ label, children }: { label?: string | undefined; children: string }) {
  return (
    <section className="grid gap-1.5" aria-label={label}>
      {label && <h2 className="text-xs font-medium">{label}</h2>}
      <div className="rounded-lg border border-border/75 bg-card/50 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
        {children}
      </div>
    </section>
  );
}
