import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { observer, useStore } from "r-state-tree/react";
import type { WidgetAction, WidgetActionIcon } from "../../contracts/widgets/widget-view";
import { captureTime } from "../../contracts/desktop/capture-text";
import { useTouchLayout } from "../lib/phone-layout";
import { visibleActions } from "../lib/visible-actions";
import { cn } from "../lib/utils";
import { RootStore } from "../stores/RootStore";
import {
  WAITING_QUESTION,
  type ConversationActivity,
  type ConversationModeStore,
} from "../stores/ConversationModeStore";
import type { WidgetViewStore } from "../stores/WidgetViewStore";
import { StopAnswerButton, UnsentVoiceControls } from "./chat-conversation-controls";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { LoadingSpinner } from "./ui/loading-state";
import { Popover, PopoverContent, PopoverIconTrigger } from "./ui/popover";
import { TooltipBubble, useTooltip } from "./ui/tooltip";
import { VoiceMeter } from "./ui/voice-meter";
import {
  AudioLinesIcon,
  AudioLinesOffIcon,
  BotIcon,
  CheckIcon,
  CopyIcon,
  EarIcon,
  EarOffIcon,
  EditIcon,
  EraserIcon,
  HandIcon,
  HeldMessageIcon,
  InfoIcon,
  LinkIcon,
  MicrophoneIcon,
  MoreIcon,
  MoveIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  ReloadIcon,
  RemoveIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  SpeakerIcon,
  StarIcon,
  StopIcon,
  UndoIcon,
  UpdateIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "./ui/icons";
import { describedTooltip } from "./ui/tooltip";

const icons = {
  check: () => <CheckIcon />,
  copy: () => <CopyIcon />,
  edit: () => <EditIcon />,
  erase: () => <EraserIcon />,
  hand: () => <HandIcon />,
  info: () => <InfoIcon />,
  link: () => <LinkIcon />,
  microphone: () => <MicrophoneIcon />,
  move: () => <MoveIcon />,
  pause: () => <PauseIcon />,
  play: () => <PlayIcon />,
  plus: () => <PlusIcon />,
  refresh: () => <ReloadIcon />,
  remove: () => <RemoveIcon />,
  search: () => <SearchIcon />,
  send: () => <SendIcon />,
  settings: () => <SettingsIcon />,
  star: () => <StarIcon />,
  undo: () => <UndoIcon />,
  voice: () => <AudioLinesIcon />,
  "zoom-in": () => <ZoomInIcon />,
  "zoom-out": () => <ZoomOutIcon />,
} satisfies Record<WidgetActionIcon, () => React.JSX.Element>;

function ActionButton({
  action,
  menu = false,
  onPress,
}: {
  action: WidgetAction;
  menu?: boolean;
  onPress?(event: MouseEvent): void;
}) {
  const { disabled, pressed } = action;
  const reason = disabled === true || !disabled ? undefined : disabled;
  return (
    <Button
      size="sm"
      role={menu ? (pressed === undefined ? "menuitem" : "menuitemcheckbox") : undefined}
      variant={action.prominent && !menu ? "default" : "ghost"}
      data-tooltip={reason ?? action.description}
      // Stays focusable, so that everyone can learn the reason.
      aria-disabled={disabled ? true : undefined}
      aria-description={reason ?? action.description}
      aria-pressed={menu ? undefined : pressed}
      aria-checked={menu ? pressed : undefined}
      className={cn(
        "shrink-0 gap-1.5",
        menu && "w-full justify-start px-2",
        !(action.prominent && !menu) && "text-foreground",
        pressed && "bg-muted",
        disabled && "cursor-default opacity-45",
      )}
      onClick={onPress}
    >
      {action.icon && icons[action.icon]()}
      {action.label}
    </Button>
  );
}

const WidgetActions = observer(function WidgetActions({ view }: { view: WidgetViewStore }) {
  const { actions } = view;
  const touch = useTouchLayout();
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const sizes = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState<ReadonlySet<string>>();
  useLayoutEffect(() => {
    const outer = container.current;
    const row = sizes.current;
    if (!outer || !row) return;
    const measure = () => {
      const widths = Array.from(row.children, (child) => child.getBoundingClientRect().width);
      // Text has fractions of a pixel, and `clientWidth` would round them away.
      const available = Math.ceil(outer.getBoundingClientRect().width);
      const next = visibleActions(actions, widths, available, touch ? 48 : 32);
      setVisible((now) =>
        now?.size === next.size && [...next].every((id) => now.has(id)) ? now : next,
      );
    };
    measure();
    if (!window.ResizeObserver) return;
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    observer.observe(row);
    return () => observer.disconnect();
  }, [actions, touch]);
  if (!actions.length) return null;
  const more = actions.filter(({ id }) => visible && !visible.has(id));
  const press = (action: WidgetAction) => (event: MouseEvent) =>
    view.press(action.id, event.nativeEvent.isTrusted);
  return (
    <div
      ref={container}
      role="group"
      aria-label={`Actions of ${view.title}`}
      data-widget-actions
      className="min-w-8 shrink overflow-hidden touch:min-w-11"
    >
      {/* Keeps the full width, so the bar knows when more buttons fit again. */}
      <div aria-hidden="true" inert className="invisible h-0 overflow-hidden">
        <div ref={sizes} className="flex w-max gap-1">
          {actions.map((action) => (
            <ActionButton key={action.id} action={action} />
          ))}
        </div>
      </div>
      <div className="flex items-center justify-end gap-1">
        {actions
          .filter((action) => !more.includes(action))
          .map((action) => (
            <ActionButton key={action.id} action={action} onPress={press(action)} />
          ))}
        {more.length > 0 && (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverIconTrigger
              tooltip={`More actions of ${view.title}`}
              aria-haspopup="menu"
              className="shrink-0"
            >
              <MoreIcon />
            </PopoverIconTrigger>
            <PopoverContent
              role="menu"
              aria-label={`More actions of ${view.title}`}
              align="end"
              className="w-56 p-1"
            >
              {more.map((action) => (
                <ActionButton
                  key={action.id}
                  menu
                  action={action}
                  onPress={(event) => {
                    if (action.disabled) return;
                    press(action)(event);
                    setOpen(false);
                  }}
                />
              ))}
            </PopoverContent>
          </Popover>
        )}
      </div>
    </div>
  );
});

/** Cake's own. Nothing in the frame can show or press it. */
const UpdateButton = observer(function UpdateButton({ view }: { view: WidgetViewStore }) {
  const update = view.templateUpdate;
  if (!update) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      className="shrink-0 gap-1.5"
      aria-label={update.running ? `Updating ${view.title}` : `Update ${view.title}`}
      {...describedTooltip(
        "This widget’s template has a newer version. Saved content stays; the widget reloads.",
      )}
      disabled={update.running}
      onClick={() => void view.props.views.templateUpdates.update(view)}
    >
      {update.running ? <LoadingSpinner /> : <UpdateIcon />}
      {update.running ? "Updating" : "Update"}
    </Button>
  );
});

const activityNames = {
  starting: "Starting",
  listening: "Listening",
  sending: "Sending",
  thinking: "Thinking",
  answering: "Answering",
} satisfies Record<ConversationActivity, string>;

const activityIcons = {
  starting: () => (
    <span aria-hidden="true">
      <LoadingSpinner />
    </span>
  ),
  listening: ({ level }) => (
    <span className="text-destructive">
      <VoiceMeter level={level} size="sm" />
    </span>
  ),
  muted: () => (
    <span className="text-muted-foreground">
      <AudioLinesOffIcon />
    </span>
  ),
  reconnecting: () => (
    <span className="text-attention-ink motion-safe:animate-pulse">
      <MicrophoneIcon />
    </span>
  ),
  waiting: () => (
    <span className="text-attention-ink">
      <MoreIcon />
    </span>
  ),
  sending: () => (
    <span className="text-accent">
      <SendIcon />
    </span>
  ),
  thinking: () => (
    <span className="motion-safe:animate-pulse">
      <BotIcon />
    </span>
  ),
  answering: () => (
    <span className="text-accent">
      <SpeakerIcon />
    </span>
  ),
} satisfies Record<string, (props: { level: number }) => React.JSX.Element>;

function activityOf(voice: ConversationModeStore) {
  const { activity = "starting", muted } = voice;
  if (voice.waitingForMore && activity !== "sending")
    return { icon: "waiting", name: WAITING_QUESTION } as const;
  if (activity !== "listening") {
    const name = activityNames[activity];
    return { icon: activity, name: muted ? `Muted, ${name.toLowerCase()}` : name } as const;
  }
  if (muted) return { icon: "muted", name: "Muted" } as const;
  if (voice.reconnecting) return { icon: "reconnecting", name: "Reconnecting microphone" } as const;
  return { icon: "listening", name: activityNames.listening } as const;
}

/** What the user said waits for the end of the agent's turn. */
function HeldWords() {
  const { anchor, show, hide } = useTooltip();
  const name = "Not sent yet, waits for the agent";
  return (
    <>
      <span
        role="status"
        className="grid size-7 shrink-0 place-items-center text-attention-ink"
        onMouseEnter={(event) => show(event.currentTarget)}
        onMouseLeave={hide}
      >
        <HeldMessageIcon />
        <span className="sr-only">{name}</span>
      </span>
      {anchor && <TooltipBubble label={name} anchor={anchor} />}
    </>
  );
}

/** The user talks with the chat while this widget has joined. Cake's own sign, like a recording's. */
const ConversationStatus = observer(function ConversationStatus({
  view,
}: {
  view: WidgetViewStore;
}) {
  const voice = view.props.views.props.voice!.mode;
  const { muted } = voice;
  const { icon, name } = activityOf(voice);
  const Activity = activityIcons[icon];
  const { anchor, show, hide } = useTooltip();
  return (
    <>
      {/* First, so that the buttons stay where they are when it appears. */}
      {voice.keepsWords && <HeldWords />}
      <span
        role="status"
        data-activity={icon}
        // The same width in every state, so that nothing beside it moves.
        className="grid size-7 shrink-0 place-items-center text-foreground"
        onMouseEnter={(event) => show(event.currentTarget)}
        onMouseLeave={hide}
      >
        <Activity level={voice.level} />
        <span className="sr-only">{name}</span>
      </span>
      {anchor && <TooltipBubble label={name} anchor={anchor} />}
      <StopAnswerButton conversation={voice} />
      <IconButton
        tooltip={muted ? "Unmute" : "Mute"}
        className={cn(
          muted &&
            "bg-primary text-primary-foreground shadow-2xs hover:bg-primary/90 hover:text-primary-foreground active:bg-primary/85",
        )}
        disabled={voice.phase !== "active"}
        onClick={() => void voice.setMuted(!muted)}
      >
        {muted ? <EarOffIcon /> : <EarIcon />}
      </IconButton>
      <IconButton tooltip="End voice mode" onClick={() => view.endConversation()}>
        <StopIcon />
      </IconButton>
    </>
  );
});

/** Cake's own sign that a widget listens. No widget can change or hide it. */
const RecordingStatus = observer(function RecordingStatus({ view }: { view: WidgetViewStore }) {
  const { recording } = view;
  if (view.conversation) return <ConversationStatus view={view} />;
  if (!recording) return null;
  const listening = recording.active && !recording.paused;
  return (
    <>
      <span
        className={cn(
          "flex shrink-0 items-center gap-1.5 text-xs font-medium tabular-nums",
          listening ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {listening ? (
          recording.phase === "starting" ? (
            <LoadingSpinner />
          ) : (
            <VoiceMeter level={recording.level} size="sm" />
          )
        ) : (
          <>
            {recording.recognizing && <LoadingSpinner />}
            <span>
              {recording.paused ? "Paused" : recording.recognizing ? "Transcribing" : "Recorded"}
            </span>
          </>
        )}
        {captureTime(recording.elapsedMs)}
      </span>
      {recording.active ? (
        <Button
          size="sm"
          variant="outline"
          className="shrink-0 gap-1"
          aria-label={`Stop recording in ${view.title}`}
          onClick={() => void recording.stop()}
        >
          <StopIcon />
          Stop
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          aria-label={`Discard the recording in ${view.title}`}
          onClick={() => view.discard()}
        >
          Discard
        </Button>
      )}
    </>
  );
});

const COVER_CHECK_MS = 250;
/** False while the element is scrolled away, hidden, or under something else that Cake draws. */
function uncovered(element: HTMLElement) {
  const { x, y, width, height } = element.getBoundingClientRect();
  const top = document
    .elementsFromPoint(x + width / 2, y + height / 2)
    // The controls below stand in for this element, so they must not keep themselves alive.
    .find((candidate) => !candidate.closest("[data-slot=widget-recordings]"));
  return top !== undefined && element.contains(top);
}

/** What Cake shows for one widget view: the widget's buttons, and beside them Cake's own state. */
export const WidgetToolbar = observer(function WidgetToolbar({
  view,
  divided = false,
}: {
  view: WidgetViewStore;
  /** Cake's own controls follow. */
  divided?: boolean;
}) {
  const status = useRef<HTMLDivElement>(null);
  const { listens } = view;
  useEffect(() => {
    const element = status.current;
    if (!listens || !element || !document.elementsFromPoint) return;
    // No event tells that something covers the toolbar, such as a fullscreen message.
    const check = () => {
      view.toolbarVisible = uncovered(element);
    };
    check();
    const timer = setInterval(check, COVER_CHECK_MS);
    return () => {
      clearInterval(timer);
      view.toolbarVisible = true;
    };
  }, [listens, view]);
  if (!view.hasControls) return null;
  return (
    <div
      data-slot="widget-toolbar"
      className="flex min-w-0 items-center gap-2 [app-region:no-drag]"
      // Toolbars can sit in a handle that drags the whole widget.
      onPointerDown={(event) => event.stopPropagation()}
    >
      <WidgetActions view={view} />
      <UpdateButton view={view} />
      {listens && (
        <div
          ref={status}
          role="group"
          aria-label={`${view.conversation ? "Voice mode" : "Recording"} in ${view.title}`}
          className="flex shrink-0 items-center gap-1.5"
        >
          <RecordingStatus view={view} />
        </div>
      )}
      {divided && (
        <div aria-hidden="true" className="h-4 w-px shrink-0 bg-border/60 phone:hidden" />
      )}
    </div>
  );
});

function RecordingCard({
  title,
  voice = false,
  children,
}: {
  title: string;
  voice?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={`${voice ? "Voice mode" : "Recording"} in ${title}`}
      className="flex max-w-96 items-center gap-2 rounded-lg border border-border bg-popover py-1 pr-1 pl-3 text-popover-foreground shadow-md"
    >
      <span className="min-w-0 truncate text-xs">{title}</span>
      {children}
    </div>
  );
}

/**
 * Stop stays in reach while the widget that listens is scrolled away, covered or behind another tab.
 * A recording that outlived its widget because Cake could not write it down is here as well.
 */
export const HiddenWidgetRecordings = observer(function HiddenWidgetRecordings() {
  const root = useStore(RootStore);
  const views = root.widgetViewsStore;
  const { hiddenListeners, unwrittenRecordings } = views;
  const count = hiddenListeners.length + unwrittenRecordings.length;
  const controls = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    root.widgetRecordingsBottom = controls.current?.getBoundingClientRect().bottom ?? 0;
    return () => {
      root.widgetRecordingsBottom = 0;
    };
  }, [count, root]);
  if (!count) return null;
  return (
    <div
      ref={controls}
      data-slot="widget-recordings"
      // Above the undocked terminal and everything that opens over it.
      className="fixed top-[calc(60px+var(--safe-top))] left-1/2 z-[120] flex -translate-x-1/2 flex-col gap-2"
    >
      {unwrittenRecordings.map((view) => (
        <RecordingCard key={view.props.id} title={view.title}>
          <span className="shrink-0 text-xs font-medium text-destructive">Not written down</span>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => void views.writeDown(view)}
          >
            Try again
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            aria-label={`Discard the recording in ${view.title}`}
            onClick={() => views.forget(view)}
          >
            Discard
          </Button>
        </RecordingCard>
      ))}
      {hiddenListeners.map((view) => (
        <RecordingCard key={view.props.id} title={view.title} voice={Boolean(view.conversation)}>
          <RecordingStatus view={view} />
          {view.conversation && (
            <UnsentVoiceControls conversation={view.props.views.props.voice!.mode} subtle />
          )}
        </RecordingCard>
      ))}
    </div>
  );
});
