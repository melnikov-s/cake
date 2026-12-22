import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { observer } from "r-state-tree/react";
import type { ModelReferenceStore } from "../stores/ModelReferenceStore";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { ChevronDownIcon } from "./ui/icons";
import { IntegrationIcon } from "./ui/integration-icon";

/**
 * Which integration the # picker lists. A native select can't draw icons, and pressing inside a
 * second popover would dismiss the picker, so the list lies over the picker's own content. It
 * works like a select: focus stays on the button, and arrows, Enter, Space and Escape do what they
 * do there.
 */
export const ModelReferenceIntegrations = observer(function ModelReferenceIntegrations({
  references,
  onChange,
}: {
  references: ModelReferenceStore;
  onChange(integration: string): void;
}) {
  const id = useId();
  const active = useRef<HTMLButtonElement>(null);
  const [activeIndex, setActiveIndex] = useState<number>();
  const { choices, selected } = references;
  const open = activeIndex !== undefined;
  useLayoutEffect(() => {
    active.current?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex]);
  if (!selected) return null;

  const close = () => setActiveIndex(undefined);
  const show = () =>
    setActiveIndex(
      Math.max(
        0,
        choices.findIndex((choice) => choice.id === selected.id),
      ),
    );
  const choose = (integration: string) => {
    close();
    if (integration !== selected.id) onChange(integration);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Tab") return close();
    const last = choices.length - 1;
    const next =
      event.key === "ArrowDown"
        ? Math.min((activeIndex ?? 0) + 1, last)
        : event.key === "ArrowUp"
          ? Math.max((activeIndex ?? 0) - 1, 0)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : undefined;
    if (!open) {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      show();
    } else if (next !== undefined) setActiveIndex(next);
    else if (event.key === "Enter" || event.key === " ") choose(choices[activeIndex]?.id ?? "");
    else if (event.key === "Escape") close();
    else return;
    event.preventDefault();
    // Escape closes this list, not the whole picker.
    event.stopPropagation();
  };

  return (
    <div className="relative text-xs">
      <div className="flex items-center justify-between gap-3">
        <span id={`${id}-label`} className="font-medium">
          Integration
        </span>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-labelledby={`${id}-label`}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? `${id}-list` : undefined}
          aria-activedescendant={open ? `${id}-${activeIndex}` : undefined}
          className="h-8 w-52 justify-start gap-2 px-2.5 text-xs font-normal active:scale-100"
          onClick={() => (open ? close() : show())}
          onKeyDown={onKeyDown}
          onBlur={close}
        >
          {selected.identity && <IntegrationIcon integration={selected.identity} decorative />}
          <span className="min-w-0 flex-1 truncate text-left">{selected.name}</span>
          <ChevronDownIcon />
        </Button>
      </div>
      {open && (
        <div
          id={`${id}-list`}
          role="listbox"
          data-slot="model-reference-integrations"
          aria-labelledby={`${id}-label`}
          className="absolute top-full right-0 z-10 mt-1 max-h-40 w-52 scroll-py-1 overflow-y-auto overscroll-contain rounded-md border border-border bg-popover p-1 shadow-lg"
        >
          {choices.map((choice, index) => (
            <Button
              key={choice.id}
              ref={index === activeIndex ? active : undefined}
              id={`${id}-${index}`}
              type="button"
              variant="ghost"
              role="option"
              aria-selected={choice.id === selected.id}
              tabIndex={-1}
              className={cn(
                "h-7 w-full justify-start gap-2 px-2 text-xs font-normal hover:bg-transparent active:scale-100",
                choice.id === selected.id && "font-semibold",
                index === activeIndex && "bg-muted hover:bg-muted",
              )}
              // Focus stays on the button, whose blur closes the list.
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setActiveIndex(index)}
              onClick={() => choose(choice.id)}
            >
              {choice.identity ? (
                <IntegrationIcon integration={choice.identity} decorative />
              ) : (
                <span className="size-4 shrink-0" />
              )}
              <span className="min-w-0 truncate">{choice.name}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
});
