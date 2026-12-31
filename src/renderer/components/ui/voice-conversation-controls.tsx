import { LoadingSpinner } from "./loading-state";
import { IconButton } from "./icon-button";
import { Button } from "./button";
import { TooltipBubble, useTooltip } from "./tooltip";
import { cn } from "@/lib/utils";
import { AudioLinesIcon, CountdownRingIcon, EarIcon, EarOffIcon, StopIcon } from "./icons";

export interface VoiceConversationControlsProps {
  active: boolean;
  preparing: boolean;
  reconnecting?: boolean;
  loadingVoice?: boolean;
  muted: boolean;
  disabled: boolean;
  sendProgress?: number;
  /** The user seems to have more to say, so sending waits longer than usual. */
  waitingForMore?: boolean;
  onCancelSend?(): void;
  onEnter(): void;
  onMute(muted: boolean): void;
  onExit(): void;
}

export function VoiceConversationControls(props: VoiceConversationControlsProps) {
  const { anchor, show, hide } = useTooltip();
  return (
    <div className="flex shrink-0 items-center gap-1.5" aria-label="Voice mode">
      {!props.active && !props.preparing ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 rounded-[7px] px-2 text-xs font-medium text-muted-foreground shadow-none hover:bg-foreground/[0.06] hover:text-foreground"
          aria-label="Enter voice mode"
          disabled={props.disabled}
          onMouseEnter={(event) => show(event.currentTarget)}
          onMouseLeave={hide}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
          }}
          onBlur={hide}
          onClick={() => {
            hide();
            props.onEnter();
          }}
        >
          <AudioLinesIcon />
          Voice
          {anchor && <TooltipBubble label="Enter voice mode" anchor={anchor} />}
        </Button>
      ) : (
        <>
          {props.preparing || props.reconnecting ? (
            <IconButton
              tooltip={props.reconnecting ? "Reconnecting microphone…" : "Preparing voice…"}
              ariaLabel={props.reconnecting ? "Reconnecting microphone" : "Preparing voice mode"}
              aria-busy
              disabled
              className="rounded-full"
            >
              <span aria-hidden="true" className="grid">
                <LoadingSpinner />
              </span>
            </IconButton>
          ) : (
            <IconButton
              tooltip={
                props.sendProgress !== undefined
                  ? props.waitingForMore
                    ? "Waiting for you to finish — cancel send"
                    : "Sending after pause — cancel send"
                  : props.muted
                    ? "Input muted — unmute input"
                    : "Listening — mute input"
              }
              ariaLabel={
                props.sendProgress !== undefined
                  ? "Cancel automatic send"
                  : props.muted
                    ? "Unmute input"
                    : "Mute input"
              }
              className={cn(
                "w-auto grid-flow-col rounded-full pr-2.5 text-xs",
                !props.muted && "bg-accent/10",
              )}
              pressedAppearance="subtle"
              aria-pressed={!props.muted}
              onClick={() =>
                props.sendProgress !== undefined
                  ? props.onCancelSend?.()
                  : props.onMute(!props.muted)
              }
            >
              <span className="relative grid size-7 place-items-center">
                {props.muted ? <EarOffIcon /> : <EarIcon />}
                {props.sendProgress !== undefined && (
                  <CountdownRingIcon progress={props.sendProgress} />
                )}
              </span>
              {props.muted ? "Mic off" : props.waitingForMore ? "Waiting for the rest" : "Mic on"}
            </IconButton>
          )}
          {props.loadingVoice && (
            <IconButton
              tooltip="Loading voice…"
              ariaLabel="Loading voice"
              aria-busy
              disabled
              className="rounded-full"
            >
              <span aria-hidden="true" className="grid">
                <LoadingSpinner />
              </span>
            </IconButton>
          )}
          <IconButton tooltip="Exit voice mode" onClick={props.onExit}>
            <StopIcon />
          </IconButton>
        </>
      )}
    </div>
  );
}
