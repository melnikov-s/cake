import { Button } from "@/components/ui/button";
import { CheckIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

/** The answers an agent offers at the end of its message. A click sends the label. */
export function MessageAnswerButtons({
  labels,
  chosen,
  disabled,
  onAnswer,
}: {
  labels: readonly string[];
  chosen?: string;
  disabled: boolean;
  onAnswer(label: string): void;
}) {
  return (
    <div
      data-slot="message-answers"
      role="group"
      aria-label="Answers"
      className="mt-0.5 flex min-w-0 flex-wrap gap-1.5 px-0.5 phone:gap-2"
    >
      {labels.map((label) => {
        const pressed = label === chosen;
        const answered = chosen !== undefined;
        return (
          <Button
            key={label}
            variant={answered && !pressed ? "ghost" : "outline"}
            size="sm"
            disabled={disabled || answered}
            aria-pressed={answered ? pressed : undefined}
            className={cn(
              "h-auto min-h-7 max-w-full gap-1.5 py-1 text-left whitespace-normal phone:px-4 phone:text-sm",
              pressed && "bg-muted shadow-none disabled:opacity-100",
              answered && !pressed && "text-foreground",
            )}
            onClick={() => onAnswer(label)}
          >
            {pressed && <CheckIcon />}
            {label}
          </Button>
        );
      })}
    </div>
  );
}
