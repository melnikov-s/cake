import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { WidgetTabPicker } from "./widget-tab-picker";
import { IconSizeProvider } from "./ui/icon-size";
import { selectOnPress } from "../lib/select-on-press";
import { cn } from "../lib/utils";
import {
  chooseWorkspaceTabStage,
  measuredWorkspaceTabStages as measuredStages,
  workspaceTabPresentation,
  type MeasuredWorkspaceTabStage,
  type WorkspaceTabStage,
} from "../lib/workspace-tab-stage";

export interface WorkspaceTab {
  id: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  /** Must be idempotent: a mouse press calls it on the way down and again on the click. */
  onSelect(): void;
  /** For choosing the tab that is open already, such as to go back to its list. */
  onReselect?(): void;
  /** Accessible name in every stage; defaults to the label. */
  ariaLabel?: string;
  /** Tooltip; icon-only tabs fall back to the accessible name. */
  title?: string;
  /** Shown after the label at full width. */
  counts?: ReactNode;
  /** Compact counts shown beside the icon once the label collapses. */
  badges?: ReactNode;
}

const tabClassName = (active: boolean, iconOnly: boolean) =>
  cn(
    "inline-flex h-7 phone:h-10 min-w-0 shrink-0 items-center gap-1.5 rounded-lg border text-xs whitespace-nowrap transition-colors outline-none select-none cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset",
    iconOnly ? "gap-0.5 px-1 phone:px-3" : "px-2.5",
    active
      ? "border-accent/35 bg-accent/15 font-semibold text-accent"
      : "border-transparent font-medium text-muted-foreground hover:bg-foreground/[0.055] hover:text-foreground",
  );

/** A tab of the top bar: 44px to tap, with a lower highlight that leaves the bar some air. */
const barTabClassName = (active: boolean, iconOnly: boolean) =>
  cn(
    "relative isolate inline-flex h-11 min-w-11 shrink-0 cursor-pointer touch-manipulation items-center justify-center gap-1.5 text-xs whitespace-nowrap outline-none select-none",
    "before:absolute before:inset-x-0.5 before:inset-y-1 before:-z-10 before:rounded-lg before:border before:border-transparent before:transition-colors before:content-[''] focus-visible:before:ring-2 focus-visible:before:ring-ring/40",
    iconOnly ? "max-w-18 flex-1 gap-0.5 px-0.5" : "px-3",
    active
      ? "font-semibold text-accent before:border-accent/35 before:bg-accent/15"
      : "font-medium text-muted-foreground hover:text-foreground hover:before:bg-foreground/[0.055]",
  );

function TabRow({
  label,
  tabs,
  stage,
  bar,
  measure = false,
}: {
  label: string;
  tabs: readonly WorkspaceTab[];
  stage: WorkspaceTabStage;
  bar: boolean;
  measure?: boolean;
}) {
  const presentation = workspaceTabPresentation(stage);
  const selected = presentation.builtIns === "selected";
  const compact = selected || presentation.builtIns === "compact";
  const collapsed = presentation.builtIns === "icon";
  return (
    <>
      <div
        role={measure ? undefined : "group"}
        aria-label={measure ? undefined : label}
        // Very large compact badges can exceed the minimum pane width. Keep
        // every tab reachable by scrolling or focus without covering the widget menu.
        className={cn(
          "flex min-w-0 items-center overflow-x-auto [scrollbar-width:none]",
          !bar && "py-0.5",
          !bar && (compact ? "gap-0.5" : collapsed ? "gap-1" : "gap-1.5"),
          bar && collapsed && "flex-1 justify-center-safe scroll-hint-x",
        )}
      >
        {tabs.map((tab) => {
          const iconOnly =
            collapsed ||
            (selected ? !tab.active : compact && (tab.id === "my-sessions" || tab.id === "chat"));
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={tab.active}
              aria-label={iconOnly ? (tab.ariaLabel ?? tab.label) : tab.ariaLabel}
              aria-description={tab.title === tab.ariaLabel ? undefined : tab.title}
              data-tooltip={iconOnly ? (tab.title ?? tab.ariaLabel ?? tab.label) : tab.title}
              tabIndex={measure ? -1 : undefined}
              {...(!measure &&
                selectOnPress(tab.onSelect, tab.active ? tab.onReselect : undefined))}
              className={cn(
                (bar ? barTabClassName : tabClassName)(tab.active, iconOnly),
                compact && !iconOnly && (bar || selected ? "gap-1 px-2" : "gap-0.5 px-1"),
              )}
            >
              {iconOnly ? (
                <>
                  <IconSizeProvider size="navigation">{tab.icon}</IconSizeProvider>
                  {tab.badges}
                </>
              ) : (
                <>
                  <span>{compact && tab.id === "sessions" ? "Sessions" : tab.label}</span>
                  {tab.counts && <> {tab.counts}</>}
                </>
              )}
            </button>
          );
        })}
      </div>
      {!bar && <WidgetTabPicker display={presentation.widget} measure={measure} />}
    </>
  );
}

/**
 * Workspace tabs that collapse in stages as their pane narrows. Hidden rows hold
 * each stage's natural width, so the choice never depends on what is shown now.
 */
export function WorkspaceTabStrip({
  label,
  tabs,
  bar = false,
}: {
  label: string;
  tabs: readonly WorkspaceTab[];
  /** The top bar of a touch screen: every tab is in `tabs`, and a row too long for it scrolls. */
  bar?: boolean;
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<WorkspaceTabStage>("full");
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const rows = new Map(
      measuredStages.map((stage) => [
        stage,
        strip.querySelector<HTMLElement>(`[data-measure-stage="${stage}"]`),
      ]),
    );
    const measure = () => {
      const available = strip.getBoundingClientRect().width;
      // Not laid out (hidden pane): keep the current stage until there is a width.
      if (available <= 0) return;
      const width = (stage: MeasuredWorkspaceTabStage) =>
        rows.get(stage)?.getBoundingClientRect().width ?? 0;
      const required = {
        full: width("full"),
        compact: width("compact"),
        "widget-icons": width("widget-icons"),
        selected: width("selected"),
        icons: width("icons"),
      };
      setStage((current) => chooseWorkspaceTabStage(available, required, current));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    for (const row of rows.values()) if (row) observer.observe(row);
    return () => observer.disconnect();
  }, []);
  const activeTab = tabs.find((tab) => tab.active)?.id;
  useLayoutEffect(() => {
    if (bar)
      stripRef.current
        ?.querySelector('button[aria-pressed="true"]')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [bar, activeTab, stage]);
  return (
    <div
      ref={stripRef}
      data-slot="workspace-tab-strip"
      data-stage={stage}
      className="relative flex h-full min-w-0 flex-1 items-center justify-center gap-1.5 overflow-clip [overflow-clip-margin:4px]"
    >
      <TabRow label={label} tabs={tabs} stage={stage} bar={bar} />
      <div
        aria-hidden="true"
        inert
        // Clipped here too: the strip's clip margin can reach past the screen, which would then scroll.
        className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-clip"
      >
        {measuredStages.map((measured) => (
          <div
            key={measured}
            data-measure-stage={measured}
            className="absolute top-0 left-0 flex w-max items-center gap-1.5"
          >
            <TabRow label={label} tabs={tabs} stage={measured} bar={bar} measure />
          </div>
        ))}
      </div>
    </div>
  );
}
