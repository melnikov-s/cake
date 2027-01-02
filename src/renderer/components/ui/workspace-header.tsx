import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/** How this window's shell shows the conversation's name and buttons. */
export const WorkspaceChromeContext = createContext<
  | {
      /** The main chat names its conversation, so pane headers beside it do not. */
      titleInChat?: boolean;
      /** One surface at a time: a tool has no companion beside it. */
      tabs?: boolean;
      /** Low phone screens, such as beside an open keyboard, have no height for a second bar. A
       * browser that can only show the chat has nothing else for the first one. */
      titleBar?: { title: HTMLElement | null; actions: HTMLElement | null };
    }
  | undefined
>(undefined);

/**
 * The shown conversation's buttons, for the row that names it. A layout that shows them
 * elsewhere provides undefined, so they are never on screen twice.
 */
export const ChatActionsContext = createContext<ReactNode>(undefined);

export function WorkspaceHeader({
  title,
  titleLeading,
  compact = false,
  hidden = false,
  children,
}: {
  title: ReactNode;
  titleLeading?: ReactNode;
  compact?: boolean;
  /** The chat beside this pane already shows this title and these actions. */
  hidden?: boolean;
  children: ReactNode;
}) {
  const titleBar = useContext(WorkspaceChromeContext)?.titleBar;
  if (hidden) return null;
  const actions = (
    <div
      data-slot="workspace-actions"
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] phone:max-w-[70%] phone:gap-0 [app-region:no-drag]",
        // The title bar's column is as wide as the buttons, so a share of it would cut them off.
        !(titleBar && !compact) && "max-w-[70%]",
      )}
    >
      {children}
    </div>
  );
  if (titleBar && !compact)
    return (
      <>
        {titleBar.title &&
          createPortal(
            <>
              {titleLeading}
              <div
                data-slot="workspace-title"
                className="flex h-full min-w-0 flex-1 items-center @max-[10rem]/shell-title:invisible"
              >
                {title}
              </div>
            </>,
            titleBar.title,
          )}
        {titleBar.actions && createPortal(actions, titleBar.actions)}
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
      {actions}
    </header>
  );
}
