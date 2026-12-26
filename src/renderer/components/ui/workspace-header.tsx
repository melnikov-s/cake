import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/** Native chrome lives in the shell; panes fill its slots. */
export const WorkspaceChromeContext = createContext<
  | {
      mode: HTMLElement | null;
      actions: HTMLElement | null;
      /** The main chat names its conversation, so pane headers beside it do not. */
      titleInChat?: boolean;
      /** Low phone screens, such as beside an open keyboard, have no height for a second bar. */
      title?: HTMLElement | null;
    }
  | undefined
>(undefined);

export function WorkspaceModeSlot({ children }: { children: ReactNode }) {
  const target = useContext(WorkspaceChromeContext)?.mode;
  return target === undefined ? children : target ? createPortal(children, target) : null;
}

/** Conversation actions use the shell's title bar independently of the pane's title. */
export function WorkspaceActions({
  compact = false,
  children,
}: {
  compact?: boolean;
  children: ReactNode;
}) {
  const chrome = useContext(WorkspaceChromeContext);
  const actions = (
    <div
      data-slot="workspace-actions"
      className={cn(
        "flex min-w-0 items-center gap-1 phone:gap-0 overflow-x-auto [scrollbar-width:none] [app-region:no-drag]",
        (!chrome || compact) && "max-w-[70%] shrink-0",
      )}
    >
      {children}
    </div>
  );
  return compact || !chrome ? actions : chrome.actions && createPortal(actions, chrome.actions);
}

export function WorkspaceHeader({
  title,
  titleLeading,
  compact = false,
  titleHidden = false,
  children,
}: {
  title: ReactNode;
  titleLeading?: ReactNode;
  compact?: boolean;
  /** Leave only the actions, because the chat already shows this title. */
  titleHidden?: boolean;
  children: ReactNode;
}) {
  const titleTarget = useContext(WorkspaceChromeContext)?.title;
  if (titleHidden) return <WorkspaceActions>{children}</WorkspaceActions>;
  if (titleTarget && !compact)
    return (
      <>
        {createPortal(
          <>
            {titleLeading}
            <div
              data-slot="workspace-title"
              className="flex h-full min-w-0 flex-1 items-center @max-[10rem]/shell-title:invisible"
            >
              {title}
            </div>
          </>,
          titleTarget,
        )}
        <WorkspaceActions>{children}</WorkspaceActions>
      </>
    );
  return (
    <header
      data-slot="workspace-header"
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-2 overflow-hidden border-b border-hairline-subtle",
        compact
          ? "box-content h-title-bar gap-3 px-5 [app-region:drag]"
          : "h-11 px-3.5 phone:gap-0 phone:pr-[calc(0.5rem+var(--safe-right))] phone:pl-[calc(0.5rem+var(--safe-left))]",
      )}
    >
      {titleLeading}
      <div data-slot="workspace-title" className="flex h-full min-w-0 flex-1 items-center">
        {title}
      </div>
      <WorkspaceActions compact={compact}>{children}</WorkspaceActions>
    </header>
  );
}
