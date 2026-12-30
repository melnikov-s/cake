import { cva, type VariantProps } from "class-variance-authority";
import { observer } from "r-state-tree/react";
import { useImperativeHandle, useRef, type InputHTMLAttributes, type Ref } from "react";
import {
  dictationFieldHandlers,
  useDictationInput,
  type DictationMode,
} from "../../dictation/use-dictation-input";
import { FieldRecording } from "../recorded-dictation";
import { DictationIndicator } from "./dictation-indicator";
import { cn } from "@/lib/utils";

const inputVariants = cva(
  "flex w-full min-w-0 rounded-md border border-border bg-card text-foreground shadow-2xs transition-colors placeholder:text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      size: {
        default: "h-8 px-2.5 text-xs phone:min-h-11",
        sm: "h-7 px-2 text-xs phone:min-h-11",
        lg: "h-9 px-3 text-sm phone:min-h-11",
      },
      variant: {
        default: "bg-card",
        ghost:
          "border-transparent bg-transparent shadow-none hover:bg-muted focus-visible:border-border focus-visible:bg-card",
      },
    },
    defaultVariants: {
      size: "default",
      variant: "default",
    },
  },
);

export interface InputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "size">, VariantProps<typeof inputVariants> {
  /** Off unless the text goes to a model as a message or prompt. Only `type="text"` can have it,
   * so passwords never do. */
  dictation?: DictationMode;
  ref?: Ref<HTMLInputElement>;
}

export const Input = observer(function Input({
  ref,
  className,
  type = "text",
  size,
  variant,
  dictation = false,
  onFocus,
  onBlur,
  onChange,
  onSelect,
  onKeyDown,
  onClick,
  ...props
}: InputProps) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!);
  const eligible = type === "text" && !props.disabled && !props.readOnly && dictation;
  const voice = useDictationInput(eligible, input);
  const active = voice.store?.indicatorVisible(voice.id);
  return (
    <>
      <input
        ref={input}
        type={type}
        className={cn(
          type === "checkbox" ? "accent-primary" : inputVariants({ size, variant }),
          className,
          active && "pl-8 [anchor-name:--dictating-input]",
        )}
        {...props}
        {...dictationFieldHandlers(voice, {
          onFocus,
          onBlur,
          onChange,
          onSelect,
          onKeyDown,
          onClick,
        })}
      />
      {eligible && (
        <FieldRecording id={voice.id} form={voice.submissionOwner} insert={voice.insertRecording} />
      )}
      {/* Anchored rather than wrapped, so the input stays its parent's own flex or grid item.
          One name is enough: only one field can dictate at a time. */}
      {voice.store && active && (
        <DictationIndicator
          store={voice.store}
          targetId={voice.id}
          anchor={input}
          className="top-[anchor(center)] left-[calc(anchor(left)+4px)] -translate-y-1/2 rounded-full bg-card [position-anchor:--dictating-input]"
        />
      )}
    </>
  );
});
