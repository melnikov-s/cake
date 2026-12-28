import { CopyButton } from "./ui/copy-button";
import { RestoreIcon } from "./ui/icons";
import { Popover, PopoverContent, PopoverIconTrigger } from "./ui/popover";
import { originalText, type OriginalInput } from "../../contracts/conversations/original-input";

/** What the user said, before Cake cleaned up the message. */
export function OriginalMessage({ original }: { original: OriginalInput }) {
  return (
    <Popover>
      <PopoverIconTrigger iconSize="inline" tooltip="Show original" ariaLabel="Show original">
        <RestoreIcon />
      </PopoverIconTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        aria-label="Original message"
        className="grid max-h-[min(24rem,60dvh)] w-[min(28rem,calc(100vw-1rem))] gap-2 p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">Original</span>
          <CopyButton label="original" getText={async () => originalText(original)} />
        </div>
        {original.text !== undefined && (
          <p className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">
            {original.text}
          </p>
        )}
        {original.comments?.map((item, index) => (
          <div key={index} className="grid gap-1 text-sm leading-relaxed">
            <span className="text-xs text-muted-foreground">Comment</span>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.original}</p>
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}
